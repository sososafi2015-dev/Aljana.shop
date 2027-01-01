import React, { useState, useEffect, useMemo, useRef, Suspense } from 'react';
import { lazyWithRetry, SafeBoundary } from './utils/lazyWithRetry';
import confetti from 'canvas-confetti';
import {
  clearAllLocalMutationGuards,
  extractRecordTimestampMs,
  getLocalMutationTimestamp,
  isIncomingSnapshotStale,
  recordLocalMutationTimestamp,
  safeDeleteOldStorageFileIfReplaced,
} from './utils/mediaPersistenceGuard';
import {
  dispatchAuthoritativeResyncEvent,
  resetAllClientCachesOnAuthChange,
} from './utils/cacheSyncManager';
import { 
  getStoredMembers, 
  saveMembers, 
  getStoredBoardMembers,
  saveBoardMembers,
  clearStoredBoardMembersCache,
  hasAuthorizedBoardAccessInClient,
  getStoredContributions,
  saveContributions,
  getStoredOperations, 
  saveOperations, 
  getStoredActivities, 
  saveActivities, 
  getStoredAuditLogs, 
  saveAuditLogs, 
  getStoredSettings, 
  saveSettings,
  resolveEffectiveBankSettings,
  getStoredRegistrationFields,
  saveRegistrationFields,
  getStoredUIElements,
  saveUIElements,
  normalizeUIElementsGatewayMembers,
  getStoredPolls,
  savePolls,
  getStoredMemberCardSettings,
  saveMemberCardSettings,
  recordPollVote,
  calculateFinancials,
  reconcileMemberFinancialOperations,
  reconcileUnpaidContributionDeductions,
  saveContributionsAndOperations,
  registerPendingContributionStatusUpdate,
  markPendingContributionStatusSettled,
  applyPendingContributionStatusUpdates,
  updateContributionStatusPersisted,
  isUnpaidContributionStatus,
  isUnpaidContributionRecord,
  addAuditLog,
  resetToDefaults,
  exportBackupJSON,
  exportOperationsCSV,
  getStoredLoggedInMemberId,
  saveLoggedInMemberId,
  clearLoggedInMemberId,
  getStoredSubAdmins,
  saveSubAdmins,
  getStoredCurrentAdminSession,
  saveCurrentAdminSession,
  clearCurrentAdminSession,
  getStoredCampaigns,
  saveCampaigns,
  getStoredCampaignContributions,
  saveCampaignContributions,
  getStoredContributionTypes,
  saveContributionTypes,
  getStoredDonationPresets,
  recalculateCampaignsFromContributions,
  getSettingsTimestamp,
  setSettingsTimestamp,
  getActivitiesTimestamp,
  setActivitiesTimestamp,
  getSubAdminsTimestamp,
  setSubAdminsTimestamp,
  recordDeletedActivityId,
  unrecordDeletedActivityId,
  getDeletedActivityIds,
  recordDeletedCampaignId,
  unrecordDeletedCampaignId,
  getDeletedCampaignIds,
  recordDeletedOperationId,
  getDeletedOperationIds,
  recordDeletedContributionId,
  getDeletedContributionIds,
  getUIElementsTimestamp,
  setUIElementsTimestamp,
  syncTenantRecordsFromBackend,
  ensureMandatoryPasswordFields,
  GLOBAL_REGISTRATION_FIELDS_UPDATED_EVENT,
  saveData,
  getScopedKey,
  KEYS,
  VOTING_RESTRICTED_MESSAGE,
} from './storage';
import {
  apiCreateOperation,
  apiUpdateOperationInPlace,
  apiDeleteOperation,
} from './api/operationsApi';
import { campaignsApi, apiDeleteCampaign } from './api/campaignsApi';
import { apiFetchPolls, apiVotePoll } from './api/pollsApi';
import {
  apiAddGalleryPhotos,
  apiDeleteSingleGalleryPhoto,
  apiDeleteAllGalleryPhotos,
  apiDeleteActivity,
  apiToggleActivityStatus,
  apiSyncActivities,
  apiFetchActivities,
  apiFetchActivitiesWithMeta,
  apiPublishReferenceVersion,
} from './api/activitiesApi';
import {
  publishNewReferenceVersion,
  syncTenantReferenceActivities,
  getCurrentReferenceVersion,
  isTenantReferenceOutOfSync,
} from './utils/referenceContentVersioning';
import { reconcileActivityExpensesWithOperations } from './utils/activityExpenseReconciler';
import { apiFetchSettings, apiFetchSettingsWithMeta, apiSyncSettings } from './api/settingsApi';
import { apiFetchSubAdminsWithMeta, apiSyncSubAdmins } from './api/subAdminsApi';
import { fetchGlobalContributionTypesFromServer } from './contributionTypesStorage';
import { fetchPortalSettings } from './portalSettingsStorage';
import { firestoreSyncService } from './services/firestoreSyncService';
import {
  subscribePlatformRealtime,
  subscribeTenantRealtime,
} from './services/realtimeSyncService';
import { ensurePermanentImageUrl } from './api/imageApi';
import {
  rescueLegacyVideos,
  deleteVideoFromObjectStorage,
} from './utils/videoStorageEngine';
import { 
  Member, 
  MemberStatus,
  FinancialOperation, 
  ActivityItem, 
  AuditLog, 
  AssociationSettings, 
  Language, 
  UserRole,
  MemberRegistrationField,
  UIElementConfig,
  Poll,
  PollVote,
  MemberCardSettings,
  MemberContribution,
  ContributionStatus,
  BoardMember,
  SubAdmin,
  CurrentAdminSession,
  DonationCampaign,
  CampaignContribution,
  ContributionTypeConfig,
  PaymentMethodType
} from './types';
import { defaultStoreThemeColors } from './initialData';
import { applyStoreTheme } from './utils/themeEngine';
import { checkAdminPermission } from './security';
import { GLOBAL_CONTRIBUTION_SETTINGS_EVENT } from './contributionTypesStorage';
import {
  calculateUnifiedAssociationFinancials,
  resolveActualPaymentState,
} from './utils/transparencyUtils';
import { ShieldCheck, UserCheck, UserPlus, HeartHandshake, ArrowRight, Users, LayoutDashboard, ArrowLeft, Sparkles } from 'lucide-react';
import { isSectionVisibleForUser, isProofPreviewVisibleForUser, canPrintOfficialFinancialReport } from './utils/visibilityRules';
import { fetchUIElementsApi, saveUIElementsListApi } from './api/uiElementsApi';
import { Navbar } from './components/Navbar';
import { BottomNav } from './components/BottomNav';
import { HomeSection } from './components/HomeSection';
import { Toast, ToastMessage } from './components/Toast';
import { hashPasswordWithSalt, generateSalt, verifyMemberPassword, isValidAdminSessionForTenant } from './security';
import { MainPlatformPortal } from './components/MainPlatformPortal';
import { AssociationTopBanner } from './components/AssociationTopBanner';

const FinancialDashboard = lazyWithRetry(() => import('./components/FinancialDashboard').then((m) => ({ default: m.FinancialDashboard })));
const ActivitiesSection = lazyWithRetry(() => import('./components/ActivitiesSection').then((m) => ({ default: m.ActivitiesSection })));
const MembersSection = lazyWithRetry(() => import('./components/MembersSection').then((m) => ({ default: m.MembersSection })));
const BoardMembersPage = lazyWithRetry(() => import('./components/BoardMembersPage').then((m) => ({ default: m.BoardMembersPage })));
const ExpensesLedger = lazyWithRetry(() => import('./components/ExpensesLedger').then((m) => ({ default: m.ExpensesLedger })));
const AdminPanel = lazyWithRetry(() => import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel })));
const SyomaxSmartAssistant = lazyWithRetry(() => import('./components/SyomaxSmartAssistant').then((m) => ({ default: m.SyomaxSmartAssistant })));
const AdminAuthModal = lazyWithRetry(() => import('./components/AdminAuthModal').then((m) => ({ default: m.AdminAuthModal })));
const MemberAuthModal = lazyWithRetry(() => import('./components/MemberAuthModal').then((m) => ({ default: m.MemberAuthModal })));
const MemberRegistrationModal = lazyWithRetry(() => import('./components/MemberRegistrationModal').then((m) => ({ default: m.MemberRegistrationModal })));
const MyAccountSection = lazyWithRetry(() => import('./components/MyAccountSection').then((m) => ({ default: m.MyAccountSection })));
const AddOperationModal = lazyWithRetry(() => import('./components/AddOperationModal').then((m) => ({ default: m.AddOperationModal })));
const AddActivityModal = lazyWithRetry(() => import('./components/AddActivityModal').then((m) => ({ default: m.AddActivityModal })));
const MemberFormModal = lazyWithRetry(() => import('./components/MemberFormModal').then((m) => ({ default: m.MemberFormModal })));
const MediaViewerModal = lazyWithRetry(() => import('./components/MediaViewerModal').then((m) => ({ default: m.MediaViewerModal })));
const ReceiptModal = lazyWithRetry(() => import('./components/ReceiptModal').then((m) => ({ default: m.ReceiptModal })));
const CampaignDonationModal = lazyWithRetry(() => import('./components/CampaignDonationModal').then((m) => ({ default: m.CampaignDonationModal })));
const MasterPlatformAdmin = lazyWithRetry(() => import('./components/MasterPlatformAdmin').then((m) => ({ default: m.MasterPlatformAdmin })));
const MasterAdminAuthModal = lazyWithRetry(() => import('./components/MasterAdminAuthModal').then((m) => ({ default: m.MasterAdminAuthModal })));
const CreateAssociationWizardModal = lazyWithRetry(() => import('./components/CreateAssociationWizardModal').then((m) => ({ default: m.CreateAssociationWizardModal })));
const SuspendedAssociationScreen = lazyWithRetry(() => import('./components/SuspendedAssociationScreen').then((m) => ({ default: m.SuspendedAssociationScreen })));
const PlatformActivationScreen = lazyWithRetry(() => import('./components/PlatformActivationScreen').then((m) => ({ default: m.PlatformActivationScreen })));
const AssociationLoginModal = lazyWithRetry(() => import('./components/AssociationLoginModal').then((m) => ({ default: m.AssociationLoginModal })));
import { 
  getActiveTenantId, 
  setActiveTenantId, 
  resolveTenantIdFromUrl,
  getTenantById, 
  getAllTenants,
  saveAllTenants,
  syncTenantsFromBackend,
  updateTenantDetails,
  defaultTenants, 
  MASTER_TEMPLATE_TENANT_ID,
  saveTenantData,
  TENANT_DATA_KEYS,
  getMasterAdminSession,
  setMasterAdminSession,
  authenticatePlatformAccount
} from './tenantStorage';
import {
  clearTenantAuthToken,
  clearMasterAuthToken,
  getEffectiveAuthTokenForTenant,
  setTenantAuthToken,
  setMasterAuthToken,
} from './authSessionClient';
import { auth, getFirebaseIdTokenHeader } from './firebase';
import { syncPaymentsFromBackend } from './paymentStorage';
import { AssociationTenant } from './types';
import { useAssociationSectionsConfig } from './associationSectionsStorage';
import { normalizeAssociationDomains } from './utils/associationDomains';
import { resolveAssociationCurrency, getCurrencyLabel } from './utils/currencyEngine';
import { useLanguage } from './context/LanguageContext';
import {
  getLocalizedAssociationName,
  getLocalizedAssociationTagline,
  getLocalizedCityName,
  getLocalizedCountryName,
  getLocalizedText,
} from './utils/languageEngine';
import { resolveRouteInfoFromUrl, type PublicPageKey } from './seo/seoRegistry';
import { useSeoManager } from './seo/useSeoManager';
import { PaymentVerifiedConfirmationBanner } from './components/PaymentVerifiedConfirmationBanner';
import { PaymentConfirmationPage } from './components/PaymentConfirmationPage';
import {
  getAllPlatformSupportDonations,
  getPlatformSupportSettings,
  normalizeConfirmationPageSettings,
  saveAllPlatformSupportDonations,
  syncPlatformSupportSettingsFromBackend,
} from './platformSupportStorage';
import {
  createOrUpdateAdCampaignRequest,
  fetchAdCampaignRequestsFromServer,
} from './adCampaignStorage';
import {
  fetchSetupServiceRequestsFromServer,
  upsertConfirmedSetupServiceRequestLocal,
} from './setupServiceStorage';
import {
  acquireOrderProcessingLock,
  clearCreateAdDraft,
  clearPrePaymentStateSnapshot,
  getCurrentSafeInternalPath,
  getPaymentPurposeArabicLabel,
  isPaymentConfirmationPath,
  loadPrePaymentStateSnapshot,
  markOrderCompletedClient,
  PAYMENT_CONFIRMATION_ROUTE_PATH,
  releaseOrderProcessingLock,
  sanitizeInternalReturnPath,
  saveCurrentAppNavContext,
  stripPaymentReturnParamsFromUrl,
  SYOMAX_OPEN_CONFIRMATION_PAGE_EVENT,
  SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT,
  SYOMAX_RESTORE_ADMIN_TAB_EVENT,
  type CompletedPaymentRecord,
  type PrePaymentStateSnapshot,
} from './utils/paymentReturnState';
import type { PaymentConfirmationPageSettings } from './types';

export default function App() {
  // Subscribe to central association sections config for live reactive updates across the app
  useAssociationSectionsConfig();

  // Global Unified Language Context
  const {
    lang,
    setLang,
    dir,
    tr,
    applyAssociationDefaultLanguageIfAuto,
    setLanguageScope,
    clearScopeOverride,
  } = useLanguage();
  const [role, setRole] = useState<UserRole>(() => {
    const initialTenant = resolveTenantIdFromUrl();
    if (!initialTenant || initialTenant === 'portal') {
      return 'member';
    }
    const activeMemberId = getStoredLoggedInMemberId(initialTenant);
    if (activeMemberId) {
      return 'member';
    }
    const session = getStoredCurrentAdminSession(initialTenant);
    return isValidAdminSessionForTenant(session, 'admin', initialTenant) ? 'admin' : 'member';
  });
  const [activeTab, setActiveTab] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const initialTenant = resolveTenantIdFromUrl();
        const params = new URLSearchParams(window.location.search);
        const tab = params.get('tab');
        if (tab) {
          if (tab === 'my-account' && (!initialTenant || initialTenant === 'portal')) {
            return 'home';
          }
          if (tab === 'admin') {
            if (!initialTenant || initialTenant === 'portal') {
              return 'home';
            }
            const activeMemberId = getStoredLoggedInMemberId(initialTenant);
            const session = getStoredCurrentAdminSession(initialTenant);
            if (activeMemberId || !isValidAdminSessionForTenant(session, 'admin', initialTenant)) {
              return 'home';
            }
          }
          return tab;
        }
      } catch {}
    }
    return 'home';
  });

  // Multi-Tenant Platform States:
  // Root domain "/" ALWAYS defaults to the official SYOMAX Main Platform Portal ('portal').
  // Individual associations (including Al-Nour) only open via their dedicated URL (?tenant=... or /association/...) or user click.
  const [activeTenantId, setActiveTenantIdState] = useState<string>(() => {
    const resolved = resolveTenantIdFromUrl();
    setActiveTenantId(resolved);
    return resolved;
  });
  const [tenantsVersion, setTenantsVersion] = useState(0);
  const [isCreateWizardOpen, setIsCreateWizardOpen] = useState(false);
  const [isMasterAdminOpen, setIsMasterAdminOpen] = useState(false);
  const [isMasterAdminAuthModalOpen, setIsMasterAdminAuthModalOpen] = useState(false);
  const [isAssociationLoginOpen, setIsAssociationLoginOpen] = useState(false);
  const [returnToDonations, setReturnToDonations] = useState<boolean>(() => {
    try {
      const resolved = resolveTenantIdFromUrl();
      if (resolved === 'portal') return false;
      return sessionStorage.getItem('nav_from_donations') === 'true';
    } catch {
      return false;
    }
  });
  const [activePublicPage, setActivePublicPage] = useState<PublicPageKey>(() => {
    try {
      if (typeof window !== 'undefined') {
        const info = resolveRouteInfoFromUrl(
          window.location.pathname,
          window.location.search
        );
        return info.publicPage;
      }
    } catch {}
    return 'home';
  });
  const [isDonationsPageOpenInPortal, setIsDonationsPageOpenInPortal] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const cleanPath = window.location.pathname.toLowerCase().replace(/\/+$/, '');
        if (params.get('donations') === 'true' || cleanPath === '/donations') return true;
      }
      return false;
    } catch {
      return false;
    }
  });

  const navigatePublicPage = (page: PublicPageKey) => {
    if (page === 'association_template') {
      switchTenant(MASTER_TEMPLATE_TENANT_ID);
      return;
    }
    setActivePublicPage(page);
    setIsDonationsPageOpenInPortal(page === 'donations');
    if (typeof window !== 'undefined') {
      try {
        const targetPath = page === 'home' ? '/' : `/${page}`;
        const currentFull = `${window.location.pathname}${window.location.search}`;
        if (currentFull !== targetPath) {
          window.history.pushState({ tenantId: 'portal', publicPage: page }, '', targetPath);
        }
      } catch {}
    }
  };

  const [isTenantsSynced, setIsTenantsSynced] = useState(false);
  const [highlightedCampaignId, setHighlightedCampaignId] = useState<string | null>(() => {
    try {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const campId = params.get('campaignId');
        return campId ? campId.trim() : null;
      }
    } catch {}
    return null;
  });

  // Listen to tenant and payment changes across tabs/modals for instant reactivity
  useEffect(() => {
    // Background database sync on mount to ensure freshness
    syncTenantsFromBackend()
      .then(() => {
        setIsTenantsSynced(true);
        setTenantsVersion((v) => v + 1);
      })
      .catch(() => {
        setIsTenantsSynced(true);
      });
    syncPaymentsFromBackend().catch(() => {});

    const handleTenantsUpdate = () => {
      setTenantsVersion((v) => v + 1);
    };
    const handlePaymentsUpdate = () => {
      setTenantsVersion((v) => v + 1);
    };
    const handleFieldsUpdate = (e: any) => {
      const rawActive = getActiveTenantId();
      const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      const targetTenant = e?.detail?.tenantId;
      if (e?.detail?.fields && Array.isArray(e.detail.fields) && (!targetTenant || e?.detail?.isGlobal || targetTenant === currentActive)) {
        setRegistrationFields(ensureMandatoryPasswordFields(e.detail.fields));
      } else {
        setRegistrationFields(getStoredRegistrationFields(currentActive));
      }
    };
    window.addEventListener('chayef-tenants-changed', handleTenantsUpdate);
    window.addEventListener('chayef-payments-changed', handlePaymentsUpdate);
    window.addEventListener(GLOBAL_REGISTRATION_FIELDS_UPDATED_EVENT, handleFieldsUpdate);
    window.addEventListener('storage', handleTenantsUpdate);
    return () => {
      window.removeEventListener('chayef-tenants-changed', handleTenantsUpdate);
      window.removeEventListener('chayef-payments-changed', handlePaymentsUpdate);
      window.removeEventListener(GLOBAL_REGISTRATION_FIELDS_UPDATED_EVENT, handleFieldsUpdate);
      window.removeEventListener('storage', handleTenantsUpdate);
    };
  }, []);

  // Individual Association Platform View (Scoped Tenant) - Declared unconditionally at top
  const currentTenant = useMemo(() => {
    if (activeTenantId === 'portal') {
      return defaultTenants[0];
    }
    const found = getTenantById(activeTenantId);
    if (found) return found;

    try {
      const lower = activeTenantId.toLowerCase();
      const all = getAllTenants();
      const match = all.find(
        (t) => t.id === activeTenantId || (t.slug && t.slug.toLowerCase() === lower)
      );
      if (match) return match;
    } catch {}

    const lowerDef = activeTenantId.toLowerCase();
    const defMatch = defaultTenants.find(
      (t) => t.id === activeTenantId || (t.slug && t.slug.toLowerCase() === lowerDef)
    );
    if (defMatch) return defMatch;

    if (!isTenantsSynced && activeTenantId !== MASTER_TEMPLATE_TENANT_ID) {
      return {
        ...defaultTenants[0],
        id: activeTenantId,
        name: 'جاري التحقق من حالة المنصة...',
        status: 'pending_subscription' as const,
        paymentVerified: false,
      };
    }

    // If not found in any store after sync, fallback to default active template
    return defaultTenants[0];
  }, [activeTenantId, tenantsVersion, isTenantsSynced]);

  // Stored Data States
  const [members, setMembers] = useState<Member[]>(getStoredMembers);
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>(getStoredBoardMembers);
  const [serverBalanceAccess, setServerBalanceAccess] = useState<{
    tenantId: string;
    isBoardMember: boolean;
    canViewFinancialBalance: boolean;
  } | null>(null);
  const [contributions, setContributions] = useState<MemberContribution[]>(getStoredContributions);
  const [operations, setOperations] = useState<FinancialOperation[]>(getStoredOperations);
  const [activities, setActivities] = useState<ActivityItem[]>(getStoredActivities);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>(getStoredAuditLogs);
  const [settings, setSettings] = useState<AssociationSettings>(getStoredSettings);
  const assocCurrLabel = getCurrencyLabel(resolveAssociationCurrency(settings), lang);
  const [registrationFields, setRegistrationFields] = useState<MemberRegistrationField[]>(getStoredRegistrationFields);
  const [memberCardSettings, setMemberCardSettings] = useState<MemberCardSettings>(getStoredMemberCardSettings);
  const [uiElements, setUIElements] = useState<UIElementConfig[]>(getStoredUIElements);
  const [polls, setPolls] = useState<Poll[]>(getStoredPolls);
  const [subAdmins, setSubAdmins] = useState<SubAdmin[]>(() => getStoredSubAdmins(activeTenantId));
  const [currentAdminSession, setCurrentAdminSession] = useState<CurrentAdminSession | null>(() => {
    if (!activeTenantId || activeTenantId === 'portal') return null;
    const sess = getStoredCurrentAdminSession(activeTenantId);
    return isValidAdminSessionForTenant(sess, 'admin', activeTenantId) ? sess : null;
  });

  const operationsRef = useRef<FinancialOperation[]>(operations);
  useEffect(() => {
    operationsRef.current = operations;
  }, [operations]);
  const contributionsRef = useRef<MemberContribution[]>(contributions);
  useEffect(() => {
    contributionsRef.current = contributions;
  }, [contributions]);
  const activitiesRef = useRef<ActivityItem[]>(activities);
  useEffect(() => {
    activitiesRef.current = activities;
  }, [activities]);
  const syncedRecoveredActivitiesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!Array.isArray(activities) || activities.length === 0) return;
    if (!Array.isArray(operations) || operations.length === 0) return;
    const rawActive = activeTenantId;
    const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;

    const { activities: reconciled, didChange, didRecoverFromOperations } =
      reconcileActivityExpensesWithOperations(activities, operations, currentActive);

    if (didChange) {
      setActivities(reconciled);
      saveActivities(reconciled, false, currentActive);
    }

    if (
      didRecoverFromOperations &&
      !syncedRecoveredActivitiesRef.current.has(currentActive) &&
      role === 'admin' &&
      (Boolean(auth.currentUser?.emailVerified) || Boolean(getEffectiveAuthTokenForTenant(currentActive)))
    ) {
      syncedRecoveredActivitiesRef.current.add(currentActive);
      apiSyncActivities(reconciled, currentAdminSession, currentActive).catch(() => {
        syncedRecoveredActivitiesRef.current.delete(currentActive);
      });
    }
  }, [activities, operations, activeTenantId, currentAdminSession, role]);

  // Enforce strict access control based on platform status (pending_subscription, pending_activation, inactive vs active)
  useEffect(() => {
    if (activeTenantId === 'portal') return;
    const isMasterOverride = currentAdminSession?.isMasterPlatformAdmin === true;
    const activeMemberId = getStoredLoggedInMemberId(currentTenant.id);
    if (activeMemberId) {
      if (role === 'admin') {
        setRole('member');
        saveData(KEYS.ROLE, 'member');
      }
      if (activeTab === 'admin') {
        setActiveTab('home');
      }
      return;
    }
    if (currentTenant.status !== 'active' && !isMasterOverride) {
      if (role === 'admin') {
        setRole('member');
      }
      if (activeTab === 'admin') {
        setActiveTab('home');
      }
    } else if (currentTenant.status === 'active' && !isMasterOverride) {
      const storedSess = getStoredCurrentAdminSession(currentTenant.id);
      if (
        storedSess &&
        isValidAdminSessionForTenant(storedSess, 'admin', currentTenant.id, subAdmins) &&
        role !== 'admin'
      ) {
        setCurrentAdminSession(storedSess);
        setRole('admin');
      }
    }
  }, [activeTenantId, currentTenant.id, currentTenant.status, tenantsVersion]);

  // Verify restored admin sessions against the server (refreshing Bearer token from verified Firebase Auth if needed,
  // or cleanly prompting re-login instead of leaving a stale local session that fails with 401 on uploads/deletes)
  const lastAuthExpiryPromptRef = useRef<number>(0);
  useEffect(() => {
    if (!currentAdminSession || !activeTenantId || activeTenantId === 'portal') return;
    let cancelled = false;
    const targetTenant = activeTenantId;

    const verifyOrRecoverSession = async (triggeredBy401 = false) => {
      try {
        const bearer = getEffectiveAuthTokenForTenant(targetTenant);
        const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
        const res = await fetch(
          `/api/tenants/verify-session?tenantId=${encodeURIComponent(targetTenant)}&_t=${Date.now()}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
              ...fbHeaders,
            },
            cache: 'no-store',
          }
        );

        if (cancelled) return;

        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data?.valid && data?.authToken) {
            if (data.isMaster || data.role === 'master_super_admin') {
              setMasterAuthToken(data.authToken);
            } else {
              setTenantAuthToken(targetTenant, data.authToken);
            }
          }
          // Refresh live authoritative Sub-Admin permissions & status on reload
          if (data?.valid && data?.role === 'sub_admin' && data?.subAdmin) {
            const liveSub = data.subAdmin as SubAdmin;
            setCurrentAdminSession((prev) => {
              if (!prev) return prev;
              const nextSess: CurrentAdminSession = {
                ...prev,
                tenantId: data.tenantId || targetTenant,
                fullName: liveSub.fullName || prev.fullName,
                username: liveSub.username || prev.username,
                phone: liveSub.phone || prev.phone,
                subAdmin: liveSub,
              };
              saveCurrentAdminSession(nextSess, targetTenant);
              saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, nextSess, targetTenant);
              return nextSess;
            });
            setSubAdmins((prev) => {
              const next = prev.some((s) => s.id === liveSub.id)
                ? prev.map((s) => (s.id === liveSub.id ? { ...s, ...liveSub } : s))
                : [liveSub, ...prev];
              saveSubAdmins(next, false, targetTenant);
              return next;
            });
          }
          return;
        }

        if (res.status === 401 || res.status === 403) {
          clearTenantAuthToken(targetTenant);
          if (currentAdminSession.isMasterPlatformAdmin) {
            clearMasterAuthToken();
          }
          clearCurrentAdminSession(targetTenant);
          saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, targetTenant);
          setCurrentAdminSession(null);
          setRole('member');
          saveData(KEYS.ROLE, 'member');
          if (activeTab === 'admin') {
            setActiveTab('home');
          }

          const now = Date.now();
          if (now - lastAuthExpiryPromptRef.current > 5000) {
            lastAuthExpiryPromptRef.current = now;
            if (triggeredBy401 || activeTab === 'admin') {
              setIsAdminAuthOpen(true);
              addToast(
                'info',
                'انتهت صلاحية الجلسة الإدارية. يرجى إعادة تسجيل الدخول كمسؤول لحفظ الصور والتعديلات بأمان.'
              );
            }
          }
        }
      } catch {
        // Ignore transient network failures so offline viewing is not disrupted
      }
    };

    verifyOrRecoverSession(false);

    const handleAuthExpired = () => {
      verifyOrRecoverSession(true);
    };
    window.addEventListener('syomax-auth-expired', handleAuthExpired);
    return () => {
      cancelled = true;
      window.removeEventListener('syomax-auth-expired', handleAuthExpired);
    };
  }, [currentAdminSession, activeTenantId]);

  // Isolate and sync dashboard language per association so changing one association never affects others or the portal
  useEffect(() => {
    if (!activeTenantId || activeTenantId === 'portal') {
      setLanguageScope('portal', { enforceAssociationLanguage: false });
      return;
    }
    const isAdminOrPending =
      activeTab === 'admin' ||
      role === 'admin' ||
      currentAdminSession?.isMasterPlatformAdmin === true ||
      currentTenant.status === 'pending_subscription' ||
      currentTenant.status === 'pending_activation';

    if (isAdminOrPending) {
      setLanguageScope(currentTenant.id, {
        defaultLanguage: settings?.defaultLanguage || currentTenant.defaultLanguage,
        country: settings?.country || currentTenant.country,
        isAutoLanguage: settings?.isAutoLanguage ?? currentTenant.isAutoLanguage,
        enforceAssociationLanguage: true,
      });
    } else {
      setLanguageScope('portal', { enforceAssociationLanguage: false });
    }
  }, [
    activeTenantId,
    activeTab,
    role,
    currentTenant.id,
    currentTenant.status,
    currentTenant.country,
    currentTenant.defaultLanguage,
    currentTenant.isAutoLanguage,
    settings?.country,
    settings?.defaultLanguage,
    settings?.isAutoLanguage,
    currentAdminSession?.isMasterPlatformAdmin,
    setLanguageScope,
  ]);

  // Donation Campaigns States
  const [campaigns, setCampaigns] = useState<DonationCampaign[]>(getStoredCampaigns);
  const [campaignContributions, setCampaignContributions] = useState<CampaignContribution[]>(getStoredCampaignContributions);
  const [contributionTypes, setContributionTypes] = useState<ContributionTypeConfig[]>(getStoredContributionTypes);
  const [donationModalCampaign, setDonationModalCampaign] = useState<DonationCampaign | null>(null);

  const campaignsRef = useRef<DonationCampaign[]>(campaigns);
  useEffect(() => {
    campaignsRef.current = campaigns;
  }, [campaigns]);
  const campaignContributionsRef = useRef<CampaignContribution[]>(campaignContributions);
  useEffect(() => {
    campaignContributionsRef.current = campaignContributions;
  }, [campaignContributions]);

  // Sync campaigns and contribution types with backend JSON storage & Cloud Firestore on mount / tenant switch / auth state change
  useEffect(() => {
    let isMounted = true;
    async function loadCampaignData() {
      try {
        const rawActive = getActiveTenantId();
        const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;
        const deletedIds = new Set(getDeletedCampaignIds(currentActive));

        const isDefaultSeedCover = (url?: string) => {
          if (!url) return true;
          return [
            'https://images.unsplash.com/photo-1580582932707-520aed937b7b',
            'https://images.unsplash.com/photo-1542838132-92c53300491e',
            'https://images.unsplash.com/photo-1576091160550-2173dba999ef',
            'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c',
          ].some((seed) => url.startsWith(seed));
        };

        const mergeTwoCampaigns = (a: DonationCampaign, b: DonationCampaign): DonationCampaign => {
          const aTime = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
          const bTime = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
          const primary = bTime >= aTime ? b : a;
          const secondary = bTime >= aTime ? a : b;

          let bestCover = primary.coverImage || secondary.coverImage || '';
          if (isDefaultSeedCover(primary.coverImage) && secondary.coverImage && !isDefaultSeedCover(secondary.coverImage)) {
            bestCover = secondary.coverImage;
          }

          let bestVideo = primary.videoUrl !== undefined ? primary.videoUrl : (secondary.videoUrl || '');
          if (!bestVideo && secondary.videoUrl && bTime === aTime) {
            bestVideo = secondary.videoUrl;
          }

          return {
            ...secondary,
            ...primary,
            coverImage: bestCover,
            videoUrl: bestVideo,
            updatedAt: primary.updatedAt || secondary.updatedAt,
          };
        };

        let remoteCampaignsOk = false;
        let remoteContribsOk = false;
        let remoteTypesOk = false;

        const [remoteCampaigns, remoteContribs, remoteTypes, firestoreCampaigns, firestoreContribs] = await Promise.all([
          campaignsApi.getCampaigns(currentActive).then((r) => { remoteCampaignsOk = true; return r; }).catch(() => []),
          campaignsApi.getContributions(undefined, currentActive).then((r) => { remoteContribsOk = true; return r; }).catch(() => []),
          campaignsApi.getContributionTypes(currentActive).then((r) => { remoteTypesOk = true; return r; }).catch(() => []),
          firestoreSyncService.fetchCampaignsFromFirestore(currentActive).catch(() => []),
          firestoreSyncService.fetchCampaignContributionsFromFirestore(currentActive).catch(() => []),
        ]);

        if (!isMounted) return;

        const contribById = new Map<string, CampaignContribution>();
        for (const rc of Array.isArray(remoteContribs) ? remoteContribs : []) {
          if (rc && rc.id) contribById.set(rc.id, rc);
        }
        for (const fc of Array.isArray(firestoreContribs) ? firestoreContribs : []) {
          if (!fc || !fc.id) continue;
          const existingC = contribById.get(fc.id);
          if (!existingC) {
            contribById.set(fc.id, fc);
          } else {
            const eTs = new Date((existingC as any).updatedAt || existingC.createdAt || 0).getTime() || 0;
            const fTs = new Date((fc as any).updatedAt || fc.createdAt || 0).getTime() || 0;
            if (fTs > eTs || (fc.status === 'unpaid' && existingC.status === 'pending')) {
              contribById.set(fc.id, { ...existingC, ...fc });
            }
          }
        }
        const mergedContribs = Array.from(contribById.values());

        const byId = new Map<string, DonationCampaign>();
        for (const c of Array.isArray(remoteCampaigns) ? remoteCampaigns : []) {
          if (c && c.id && !deletedIds.has(c.id)) {
            byId.set(c.id, c);
          }
        }
        for (const fc of Array.isArray(firestoreCampaigns) ? firestoreCampaigns : []) {
          if (!fc || !fc.id || deletedIds.has(fc.id)) continue;
          const existing = byId.get(fc.id);
          byId.set(fc.id, existing ? mergeTwoCampaigns(existing, fc) : fc);
        }

        let finalCampaigns = Array.from(byId.values());
        let needsCloudBackfill = false;
        if (finalCampaigns.length === 0 && deletedIds.size === 0) {
          finalCampaigns = getStoredCampaigns(currentActive);
          needsCloudBackfill = finalCampaigns.length > 0;
        }
        if (finalCampaigns.length > 0) {
          finalCampaigns = recalculateCampaignsFromContributions(
            finalCampaigns,
            mergedContribs,
            remoteContribsOk || (Array.isArray(firestoreContribs) && firestoreContribs.length > 0)
          );
        }

        if (remoteCampaignsOk || (firestoreCampaigns && firestoreCampaigns.length > 0) || finalCampaigns.length > 0) {
          setCampaigns(finalCampaigns);
          saveCampaigns(finalCampaigns, currentActive, false);
          if (needsCloudBackfill) {
            campaignsApi.saveCampaigns(finalCampaigns, currentActive).catch(() => {});
          }
        }
        if (remoteContribsOk || mergedContribs.length > 0) {
          setCampaignContributions(mergedContribs);
          saveCampaignContributions(mergedContribs, currentActive);
        }
        if (remoteTypesOk && remoteTypes.length > 0) {
          setContributionTypes(remoteTypes);
          saveContributionTypes(remoteTypes, currentActive);
        }
      } catch (err) {
        console.warn('Backend campaign synchronization note:', err);
      }
    }
    loadCampaignData();
    return () => {
      isMounted = false;
    };
  }, [activeTenantId, currentAdminSession?.tenantId, role]);

  // Listen to Global Platform Admin changes to Contribution Types & Registration Fields
  useEffect(() => {
    const handleGlobalContributionChange = (e: any) => {
      const rawActive = getActiveTenantId();
      const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      const allIncomingTypes: any[] =
        e?.detail?.types && Array.isArray(e.detail.types)
          ? e.detail.types
          : getStoredContributionTypes();

      setContributionTypes(allIncomingTypes.filter((t: any) => !t.isDeleted));

      // Check if any contribution type was deleted (`isDeleted: true`) and immediately transition linked pending contributions to 'unpaid' with '-' sign
      const deletedIds = new Set<string>();
      const deletedNames = new Set<string>();
      for (const t of allIncomingTypes) {
        if (t && t.isDeleted) {
          if (t.id) deletedIds.add(String(t.id).trim());
          if (t.nameAr) deletedNames.add(String(t.nameAr).trim());
        }
      }

      if (deletedIds.size > 0 || deletedNames.size > 0) {
        setCampaignContributions((prevCc) => {
          let changed = false;
          const nextCc = prevCc.map((cc) => {
            const isMatched =
              (cc.contributionTypeId && deletedIds.has(cc.contributionTypeId.trim())) ||
              (cc.contributionTypeName && deletedNames.has(cc.contributionTypeName.trim()));
            if (isMatched && cc.status === 'pending') {
              changed = true;
              return {
                ...cc,
                status: 'unpaid' as const,
                isNegative: true,
                amountSign: '-' as const,
              };
            }
            return cc;
          });
          if (changed) {
            saveCampaignContributions(nextCc, currentActive);
            campaignsApi.saveContributions(nextCc, currentActive).catch(() => {});
          }
          return changed ? nextCc : prevCc;
        });

        setContributions((prevMc) => {
          let changed = false;
          const nextMc = prevMc.map((mc) => {
            const isMatched =
              (mc.contributionTypeId && deletedIds.has(mc.contributionTypeId.trim())) ||
              (mc.contributionTypeName && deletedNames.has(mc.contributionTypeName.trim())) ||
              (mc.category && (deletedIds.has(mc.category.trim()) || deletedNames.has(mc.category.trim())));
            if (isMatched && mc.status === 'pending') {
              changed = true;
              return {
                ...mc,
                status: 'unpaid' as const,
                isNegative: true,
                amountSign: '-' as const,
              };
            }
            return mc;
          });
          if (changed) {
            setOperations((prevOps) => {
              const {
                reconciledContributions,
                reconciledOperations,
                removedOperationIds,
              } = reconcileUnpaidContributionDeductions(nextMc, prevOps, currentActive);
              saveContributionsAndOperations(
                reconciledContributions,
                reconciledOperations,
                currentActive,
                removedOperationIds
              );
              return reconciledOperations;
            });
          }
          return changed ? nextMc : prevMc;
        });
      }
    };
    const handleGlobalRegistrationFieldsChange = (e: any) => {
      const rawActive = getActiveTenantId();
      const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      const targetTenant = e?.detail?.tenantId;
      if (e?.detail?.fields && Array.isArray(e.detail.fields) && (!targetTenant || e?.detail?.isGlobal || targetTenant === currentActive)) {
        setRegistrationFields(ensureMandatoryPasswordFields(e.detail.fields));
      } else {
        setRegistrationFields(getStoredRegistrationFields(currentActive));
      }
    };
    const handleTransparencyRecordsUpdate = (e?: any) => {
      if (e?.detail?.skipRefetch) return;
      const rawActive = getActiveTenantId();
      const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      Promise.all([
        syncTenantRecordsFromBackend(currentActive).catch(() => null),
        campaignsApi.getContributions(undefined, currentActive).catch(() => []),
        campaignsApi.getCampaigns(currentActive).catch(() => []),
      ]).then(([syncedRecords, remoteCampaignContribs, remoteCampaigns]) => {
        if (syncedRecords) {
          if (syncedRecords.accessCapabilities) {
            setServerBalanceAccess({
              tenantId: currentActive,
              isBoardMember: syncedRecords.accessCapabilities.isBoardMember,
              canViewFinancialBalance: syncedRecords.accessCapabilities.canViewFinancialBalance,
            });
          }
          if (Array.isArray(syncedRecords.contributions)) {
            setContributions(applyPendingContributionStatusUpdates(currentActive, syncedRecords.contributions));
          }
          if (Array.isArray(syncedRecords.operations)) {
            setOperations(calculateFinancials(syncedRecords.operations).processedOperations);
          }
        }
        if (remoteCampaignContribs && Array.isArray(remoteCampaignContribs)) {
          setCampaignContributions(remoteCampaignContribs);
          saveCampaignContributions(remoteCampaignContribs, currentActive);
        }
        if (remoteCampaigns && Array.isArray(remoteCampaigns)) {
          const deletedSet = new Set(getDeletedCampaignIds(currentActive));
          const nextCamps = remoteCampaigns.filter((c) => c && c.id && !deletedSet.has(c.id));
          const contribsToApply =
            Array.isArray(remoteCampaignContribs)
              ? remoteCampaignContribs
              : getStoredCampaignContributions(currentActive);
          const recalculated = recalculateCampaignsFromContributions(
            nextCamps,
            contribsToApply,
            Array.isArray(remoteCampaignContribs)
          );
          saveCampaigns(recalculated, currentActive, false);
          setCampaigns(recalculated);
        }
      });
    };
    window.addEventListener(GLOBAL_CONTRIBUTION_SETTINGS_EVENT, handleGlobalContributionChange);
    window.addEventListener(GLOBAL_REGISTRATION_FIELDS_UPDATED_EVENT, handleGlobalRegistrationFieldsChange);
    window.addEventListener('transparency_records_updated', handleTransparencyRecordsUpdate);
    return () => {
      window.removeEventListener(GLOBAL_CONTRIBUTION_SETTINGS_EVENT, handleGlobalContributionChange);
      window.removeEventListener(GLOBAL_REGISTRATION_FIELDS_UPDATED_EVENT, handleGlobalRegistrationFieldsChange);
      window.removeEventListener('transparency_records_updated', handleTransparencyRecordsUpdate);
    };
  }, []);

  // Synchronize UI elements & custom configuration from backend JSON storage on mount and tenant switch
  useEffect(() => {
    async function loadElementsAndVisibility() {
      try {
        const currentActive = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
        const backendElements = await fetchUIElementsApi(currentActive);
        if (backendElements && Array.isArray(backendElements) && backendElements.length > 0) {
          const normalized = normalizeUIElementsGatewayMembers(backendElements);
          setUIElements(normalized);
          saveUIElements(normalized, currentActive, false);
        }
      } catch (err) {
        console.warn('UI elements server sync fallback to local storage:', err);
      }
    }
    loadElementsAndVisibility();
  }, [activeTenantId]);

  // Synchronize persistent tenant records (members, boardMembers, contributions, operations, registrationFields, auditLogs, memberCardSettings, polls) from backend database
  useEffect(() => {
    let isMounted = true;
    async function loadTenantRecordsAndPolls() {
      try {
        const rawActive = getActiveTenantId();
        const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;

        const [syncedRecords, pollsResult] = await Promise.all([
          syncTenantRecordsFromBackend(currentActive).catch(() => null),
          apiFetchPolls(currentActive).catch(() => null),
        ]);

        if (!isMounted) return;

        if (syncedRecords) {
          if (syncedRecords.accessCapabilities) {
            setServerBalanceAccess({
              tenantId: currentActive,
              isBoardMember: syncedRecords.accessCapabilities.isBoardMember,
              canViewFinancialBalance: syncedRecords.accessCapabilities.canViewFinancialBalance,
            });
          }
          const authoritativeMembers = Array.isArray(syncedRecords.members) ? syncedRecords.members : members;
          const authoritativeOps = Array.isArray(syncedRecords.operations) ? syncedRecords.operations : operations;
          const authoritativeContribs = Array.isArray(syncedRecords.contributions) ? syncedRecords.contributions : contributions;

          if (Array.isArray(syncedRecords.members)) {
            setMembers(syncedRecords.members);
          }
          if (hasAuthorizedBoardAccessInClient(currentActive)) {
            if (Array.isArray(syncedRecords.boardMembers) && syncedRecords.boardMembers.length > 0) {
              setBoardMembers(syncedRecords.boardMembers);
            } else {
              const cachedBoard = getStoredBoardMembers(currentActive);
              if (cachedBoard.length > 0) {
                setBoardMembers(cachedBoard);
              } else if (Array.isArray(syncedRecords.boardMembers)) {
                setBoardMembers(syncedRecords.boardMembers);
              }
            }
          } else {
            setBoardMembers([]);
            clearStoredBoardMembersCache(currentActive);
          }

          const { reconciledOperations, reconciledContributions, didUpdate } = reconcileMemberFinancialOperations(
            authoritativeMembers,
            authoritativeOps,
            authoritativeContribs,
            currentActive
          );

          if (didUpdate) {
            setOperations(reconciledOperations);
            setContributions(reconciledContributions);
            saveOperations(reconciledOperations, currentActive, true);
            saveContributions(reconciledContributions, currentActive, true);
          } else {
            if (Array.isArray(syncedRecords.contributions)) {
              setContributions(syncedRecords.contributions);
            }
            if (Array.isArray(syncedRecords.operations)) {
              const calculated = calculateFinancials(syncedRecords.operations);
              setOperations(calculated.processedOperations);
            }
          }

          if (Array.isArray(syncedRecords.registrationFields)) {
            setRegistrationFields(ensureMandatoryPasswordFields(syncedRecords.registrationFields));
          }
          if (Array.isArray(syncedRecords.auditLogs)) {
            setAuditLogs(syncedRecords.auditLogs);
          }
          if (syncedRecords.memberCardSettings) {
            setMemberCardSettings(syncedRecords.memberCardSettings);
          }
          if (Array.isArray((syncedRecords as any).subAdmins)) {
            const authoritativeSubs = (syncedRecords as any).subAdmins as SubAdmin[];
            setSubAdmins(authoritativeSubs);
            saveSubAdmins(authoritativeSubs, false, currentActive);
          }
        }

        if (pollsResult && pollsResult.success && Array.isArray(pollsResult.polls)) {
          setPolls(pollsResult.polls);
        }
      } catch (err) {
        console.warn('Tenant records server sync warning:', err);
      }
    }
    loadTenantRecordsAndPolls();
    return () => {
      isMounted = false;
    };
  }, [activeTenantId]);

  // Synchronize activities with backend JSON database on mount and reconcile reference version
  useEffect(() => {
    let isMounted = true;
    async function loadAndReconcileActivities() {
      try {
        const rawActive = getActiveTenantId();
        const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;
        const remoteResult = await apiFetchActivitiesWithMeta(currentActive);
        if (!isMounted) return;
        
        const localActivities = getStoredActivities(currentActive);

        let baseList = localActivities;
        if (remoteResult && Array.isArray(remoteResult.activities)) {
          const remoteTs = remoteResult.lastUpdated ? new Date(remoteResult.lastUpdated).getTime() : 0;
          const deletedIds = getDeletedActivityIds(currentActive);
          const serverClean = remoteResult.activities.filter((a) => !deletedIds.includes(a.id));
          const activeGuardTs = getLocalMutationTimestamp(`tenant:${currentActive}:activities`);

          // Trust authoritative Firebase/server data; only keep freshly created local items within active 20s write guard
          const reconciled = [...serverClean];
          if (activeGuardTs > 0) {
            const remoteIds = new Set(serverClean.map((a) => a.id));
            for (const localAct of localActivities) {
              if (localAct?.id && !remoteIds.has(localAct.id) && !deletedIds.includes(localAct.id)) {
                const actTs = extractRecordTimestampMs(localAct);
                if (actTs >= activeGuardTs - 500) {
                  reconciled.push(localAct);
                }
              }
            }
          }

          const { activities: expenseReconciled } = reconcileActivityExpensesWithOperations(
            reconciled,
            operationsRef.current,
            currentActive
          );
          baseList = expenseReconciled;
          setActivities(expenseReconciled);
          saveActivities(expenseReconciled, false, currentActive);
          if (remoteTs > 0) {
            setActivitiesTimestamp(remoteTs, currentActive);
          }
        }

        // Auto-rescue any legacy videos stored only in local IndexedDB with old blob URLs
        const rescued = await rescueLegacyVideos(baseList);
        if (rescued !== baseList && isMounted) {
          setActivities(rescued);
          saveActivities(rescued, true, currentActive);
          apiSyncActivities(rescued, currentAdminSession, currentActive).catch(console.warn);
        }
      } catch (err) {
        console.warn('Activities server sync fallback to local storage:', err);
      }
    }
    loadAndReconcileActivities();

    // Listen for reference activities updates across tabs/tenants without destructively overwriting
    const handleRefUpdate = () => {
      const rawActive = getActiveTenantId();
      const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      apiFetchActivitiesWithMeta(currentActive).then((remote) => {
        if (remote && Array.isArray(remote.activities) && remote.activities.length > 0) {
          setActivities(remote.activities);
          saveActivities(remote.activities, false, currentActive);
        }
      }).catch(console.warn);
    };

    window.addEventListener('chayef-reference-activities-updated', handleRefUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener('chayef-reference-activities-updated', handleRefUpdate);
    };
  }, [activeTenantId]);

  // Synchronize settings & branding with backend JSON database
  useEffect(() => {
    let isMounted = true;
    async function loadAndReconcileSettings() {
      try {
        const rawActive = getActiveTenantId();
        const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;
        const remoteResult = await apiFetchSettingsWithMeta(currentActive);
        if (!isMounted) return;

        if (remoteResult && remoteResult.settings) {
          const remoteTs = remoteResult.lastUpdated ? new Date(remoteResult.lastUpdated).getTime() : Date.now();
          setSettings((prev) => {
            const remoteName = remoteResult.settings.name;
            const isCorruptedRemoteName = (currentActive !== 'tenant_nour' && currentActive !== 'portal') &&
              (!remoteName || remoteName === 'جمعية الشايف');

            const safeName = isCorruptedRemoteName
              ? (prev.name && prev.name !== 'جمعية الشايف' ? prev.name : 'الجمعية')
              : (remoteName || prev.name);

            const resolvedBank = resolveEffectiveBankSettings(remoteResult.settings, prev);
            const merged: AssociationSettings = {
              ...prev,
              ...remoteResult.settings,
              name: safeName,
              ribBank: resolvedBank.ribBank,
              ibanBank: resolvedBank.ibanBank,
              bankName: resolvedBank.bankName,
              heroBadgeText: remoteResult.settings.heroBadgeText !== undefined
                ? remoteResult.settings.heroBadgeText
                : '',
              associationDomains: normalizeAssociationDomains(
                remoteResult.settings.associationDomains ?? prev.associationDomains
              ),
            };
            saveSettings(merged, false, currentActive);
            applyStoreTheme(merged.themeColors);
            if (remoteTs > 0) {
              setSettingsTimestamp(remoteTs, currentActive);
            }
            return merged;
          });
        }
      } catch (err) {
        console.warn('Settings server sync fallback to local storage:', err);
      }
    }
    loadAndReconcileSettings();
    return () => {
      isMounted = false;
    };
  }, [activeTenantId]);

  // Synchronize global contribution types and portal settings from backend on mount and when updated
  useEffect(() => {
    let isMounted = true;
    fetchGlobalContributionTypesFromServer().then((types) => {
      if (isMounted && Array.isArray(types) && types.length > 0) {
        setContributionTypes(types);
      }
    }).catch(console.warn);

    // Synchronize portal UI settings from backend database
    fetchPortalSettings().catch(console.warn);

    const handleTypesUpdate = (e: any) => {
      if (e?.detail && Array.isArray(e.detail)) {
        setContributionTypes(e.detail);
      } else {
        fetchGlobalContributionTypesFromServer().then((types) => {
          if (Array.isArray(types) && types.length > 0) {
            setContributionTypes(types);
          }
        }).catch(console.warn);
      }
    };

    window.addEventListener('global-contribution-types-updated', handleTypesUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener('global-contribution-types-updated', handleTypesUpdate);
    };
  }, []);

  // Synchronize sub-admins with backend JSON database and Cloud Firestore on mount and tenant change
  useEffect(() => {
    let isMounted = true;
    async function loadAndReconcileSubAdmins() {
      try {
        const rawActive = getActiveTenantId();
        const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;

        const [remoteResult, firestoreSubs] = await Promise.all([
          apiFetchSubAdminsWithMeta().catch(() => null),
          firestoreSyncService.fetchSubAdminsFromFirestore(currentActive).catch(() => []),
        ]);
        if (!isMounted) return;

        const remoteSubs =
          remoteResult && Array.isArray(remoteResult.subAdmins)
            ? remoteResult.subAdmins.filter(
                (s) => !s.tenantId || s.tenantId === currentActive || (currentActive === MASTER_TEMPLATE_TENANT_ID && !s.tenantId)
              )
            : null;
        const hasFirestore = Array.isArray(firestoreSubs) && firestoreSubs.length > 0;
        const hasRemote = Array.isArray(remoteSubs);

        if (hasFirestore || hasRemote) {
          // Reconcile strictly between authoritative remote sources (Firebase preferred on tie); never resurrect localStorage
          const map = new Map<string, SubAdmin>();
          for (const item of remoteSubs || []) {
            if (item && item.id) map.set(item.id, item);
          }
          for (const item of firestoreSubs || []) {
            if (item && item.id) {
              const existing = map.get(item.id);
              if (!existing) {
                map.set(item.id, item);
              } else {
                const fbTs = extractRecordTimestampMs(item);
                const srvTs = extractRecordTimestampMs(existing);
                map.set(item.id, fbTs >= srvTs ? { ...existing, ...item } : { ...item, ...existing });
              }
            }
          }
          const authoritativeSubs = Array.from(map.values());
          setSubAdmins(authoritativeSubs);
          saveSubAdmins(authoritativeSubs, false, currentActive);
        }
      } catch (err) {
        console.warn('Sub-admins server sync fallback to local storage:', err);
      }
    }
    loadAndReconcileSubAdmins();
    return () => {
      isMounted = false;
    };
  }, [activeTenantId]);

  // Security guard: If current sub-admin session is disabled by the Super Admin, terminate session immediately
  useEffect(() => {
    if (currentAdminSession && (currentAdminSession.type === 'sub_admin' || currentAdminSession.role === 'secondary_admin')) {
      const storedList = getStoredSubAdmins(currentAdminSession.tenantId || activeTenantId);
      const combined = [...storedList, ...subAdmins];
      const liveAccount =
        combined.find(
          (a) =>
            a.id === currentAdminSession.id ||
            (currentAdminSession.username &&
              a.username &&
              a.username.trim().toLowerCase() === currentAdminSession.username.trim().toLowerCase()) ||
            (currentAdminSession.phone &&
              a.phone &&
              a.phone.replace(/[\s\-\.\(\)]/g, '') === currentAdminSession.phone.replace(/[\s\-\.\(\)]/g, ''))
        ) || currentAdminSession.subAdmin;

      if (liveAccount && liveAccount.status !== 'active') {
        // Account disabled by main admin
        const revokedTenant = currentAdminSession.tenantId || activeTenantId;
        clearTenantAuthToken(revokedTenant);
        setBoardMembers([]);
        clearStoredBoardMembersCache(revokedTenant);
        setCurrentAdminSession(null);
        clearCurrentAdminSession();
        setRole('member');
        if (activeTab === 'admin') {
          setActiveTab('home');
        }
        addToast('error', 'تم تعطيل حسابك الإداري من طرف الأدمن الرئيسي. تم إنهاء الجلسة أمنياً.');
      }
    }
  }, [subAdmins, currentAdminSession]);

  const handleUpdateCampaigns = (updated: DonationCampaign[]) => {
    const rawActive = getActiveTenantId();
    const cleanTenant =
      !rawActive || rawActive === 'portal'
        ? activeTenantId && activeTenantId !== 'portal'
          ? activeTenantId
          : MASTER_TEMPLATE_TENANT_ID
        : rawActive;
    const deletedSet = new Set(getDeletedCampaignIds(cleanTenant));
    const filtered = (updated || []).filter((c) => c && c.id && !deletedSet.has(c.id));
    campaignsRef.current = filtered;
    setCampaigns(filtered);
    saveCampaigns(filtered, cleanTenant, true);
    campaignsApi.saveCampaigns(filtered, cleanTenant).catch(console.error);
  };

  const handleDeleteCampaign = async (
    campaignId: string
  ): Promise<{ success: boolean; error?: string }> => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'campaigns', 'canDelete');
    if (!permCheck.allowed) {
      const msg = permCheck.reason || 'ليس لديك صلاحية أمنية لحذف حملات التبرع والمشاريع.';
      addToast('error', msg);
      return { success: false, error: msg };
    }

    const rawActive = getActiveTenantId();
    const cleanTenant =
      !rawActive || rawActive === 'portal'
        ? activeTenantId && activeTenantId !== 'portal'
          ? activeTenantId
          : MASTER_TEMPLATE_TENANT_ID
        : rawActive;

    const prevCampaigns = campaignsRef.current;
    const prevContribs = campaignContributionsRef.current;
    const targetCampaign = prevCampaigns.find((c) => c.id === campaignId);

    // 1. Optimistic UI removal immediately upon confirmation
    recordDeletedCampaignId(campaignId, cleanTenant);
    recordLocalMutationTimestamp(`tenant:${cleanTenant}:campaigns`, Date.now());
    const optimisticCampaigns = prevCampaigns.filter((c) => c.id !== campaignId);
    const optimisticContribs = prevContribs.filter((c) => c.campaignId !== campaignId);
    campaignsRef.current = optimisticCampaigns;
    campaignContributionsRef.current = optimisticContribs;
    setCampaigns(optimisticCampaigns);
    setCampaignContributions(optimisticContribs);
    saveCampaigns(optimisticCampaigns, cleanTenant, false);
    saveCampaignContributions(optimisticContribs, cleanTenant);

    try {
      // 2. Authoritative immediate deletion from server + Firebase Firestore
      const res = await apiDeleteCampaign(campaignId, currentAdminSession, cleanTenant);

      if (!res.success) {
        // 3a. Rollback UI & local cache cleanly on failure
        unrecordDeletedCampaignId(campaignId, cleanTenant);
        campaignsRef.current = prevCampaigns;
        campaignContributionsRef.current = prevContribs;
        setCampaigns(prevCampaigns);
        setCampaignContributions(prevContribs);
        saveCampaigns(prevCampaigns, cleanTenant, false);
        saveCampaignContributions(prevContribs, cleanTenant);
        const errMsg = res.error || 'تعذر حذف الحملة من قاعدة البيانات.';
        addToast('error', errMsg);
        return { success: false, error: errMsg };
      }

      // 3b. Reconcile state with authoritative server response (no redundant re-sync)
      const deletedSet = new Set(getDeletedCampaignIds(cleanTenant));
      const finalCampaigns = (Array.isArray(res.campaigns) ? res.campaigns : optimisticCampaigns).filter(
        (c) => c && c.id && c.id !== campaignId && !deletedSet.has(c.id)
      );
      const finalContribs = (Array.isArray(res.contributions) ? res.contributions : optimisticContribs).filter(
        (c) => c && c.campaignId !== campaignId
      );
      campaignsRef.current = finalCampaigns;
      campaignContributionsRef.current = finalContribs;
      setCampaigns(finalCampaigns);
      setCampaignContributions(finalContribs);
      saveCampaigns(finalCampaigns, cleanTenant, false);
      saveCampaignContributions(finalContribs, cleanTenant);

      // Audit Log
      const updatedLogs = addAuditLog(
        'delete',
        'campaign',
        `حذف حملة تبرع نهائياً: ${targetCampaign?.title || campaignId}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);

      // 4. Display success toast ONLY after confirmed server + Firestore deletion
      addToast(
        'success',
        `تم حذف الحملة وجميع سجلات مساهماتها نهائياً بنجاح: «${targetCampaign?.title || campaignId}»`
      );
      return { success: true };
    } catch (err: any) {
      unrecordDeletedCampaignId(campaignId, cleanTenant);
      campaignsRef.current = prevCampaigns;
      campaignContributionsRef.current = prevContribs;
      setCampaigns(prevCampaigns);
      setCampaignContributions(prevContribs);
      saveCampaigns(prevCampaigns, cleanTenant, false);
      saveCampaignContributions(prevContribs, cleanTenant);
      const errMsg = err?.message || 'حدث خطأ غير متوقع أثناء حذف الحملة.';
      addToast('error', errMsg);
      return { success: false, error: errMsg };
    }
  };

  const handleUpdateCampaignContributions = (updated: CampaignContribution[]) => {
    const rawActive = getActiveTenantId();
    const cleanTenant =
      !rawActive || rawActive === 'portal'
        ? activeTenantId && activeTenantId !== 'portal'
          ? activeTenantId
          : MASTER_TEMPLATE_TENANT_ID
        : rawActive;
    const deletedSet = new Set(getDeletedCampaignIds(cleanTenant));
    const latestCampaigns = (campaignsRef.current || []).filter(
      (c) => c && c.id && !deletedSet.has(c.id)
    );
    campaignContributionsRef.current = updated;
    setCampaignContributions(updated);
    saveCampaignContributions(updated, cleanTenant);
    const recalc = recalculateCampaignsFromContributions(latestCampaigns, updated).filter(
      (c) => c && c.id && !deletedSet.has(c.id)
    );
    campaignsRef.current = recalc;
    setCampaigns(recalc);
    saveCampaigns(recalc, cleanTenant, false);
    campaignsApi.saveContributions(updated, cleanTenant).catch(console.error);
    campaignsApi.saveCampaigns(recalc, cleanTenant).catch(console.error);

    // Keep linked MemberContributions synchronized when a campaign contribution payment status changes
    const updatedById = new Map<string, CampaignContribution>();
    for (const cc of updated) {
      if (cc && cc.id) updatedById.set(cc.id, cc);
    }
    const nowIso = new Date().toISOString();
    let linkedChanged = false;
    const syncedMemberContribs = contributions.map((mc) => {
      const ccId = mc.id.startsWith('contrib-don-')
        ? mc.id.replace('contrib-don-', '')
        : mc.financialOperationId?.startsWith('op-camp-')
        ? mc.financialOperationId.replace('op-camp-', '')
        : mc.id;
      const linkedCc = updatedById.get(ccId);
      if (!linkedCc) return mc;
      const isCcUnpaid = isUnpaidContributionRecord(linkedCc);
      const targetStatus: ContributionStatus = isCcUnpaid ? 'unpaid' : linkedCc.status;
      const targetIsNegative = isCcUnpaid || targetStatus === 'rejected';
      const targetSign: '+' | '-' = targetIsNegative ? '-' : '+';
      const targetPaymentStatus = isCcUnpaid ? 'unpaid' : targetStatus === 'completed' ? 'paid' : targetStatus === 'rejected' ? 'rejected' : 'pending';
      const targetIsPaid = targetStatus === 'completed' && !targetIsNegative;
      if (
        mc.status !== targetStatus ||
        Boolean(mc.isNegative) !== targetIsNegative ||
        (mc.amountSign || '+') !== targetSign ||
        Boolean(mc.isPaid) !== targetIsPaid ||
        mc.paymentStatus !== targetPaymentStatus
      ) {
        linkedChanged = true;
        return {
          ...mc,
          status: targetStatus,
          isNegative: targetIsNegative,
          amountSign: targetSign,
          paymentStatus: targetPaymentStatus,
          isPaid: targetIsPaid,
          updatedAt: nowIso,
          _updatedAt: nowIso,
        };
      }
      return mc;
    });

    if (linkedChanged) {
      const {
        reconciledContributions,
        reconciledOperations,
        removedOperationIds,
      } = reconcileUnpaidContributionDeductions(syncedMemberContribs, operations, activeTenantId);
      setContributions(reconciledContributions);
      setOperations(reconciledOperations);
      saveContributionsAndOperations(
        reconciledContributions,
        reconciledOperations,
        activeTenantId,
        removedOperationIds
      );
    }
  };

  const handleUpdateContributionTypes = (updated: ContributionTypeConfig[]) => {
    setContributionTypes(updated);
    saveContributionTypes(updated, activeTenantId);
    campaignsApi.saveContributionTypes(updated, activeTenantId).catch(console.error);
  };

  const handleDonationCompleted = (
    newContrib: CampaignContribution,
    updatedCamp?: DonationCampaign,
    explicitTenantId?: string
  ) => {
    // 1. Strictly resolve beneficiary Association ID
    const targetTenantId =
      explicitTenantId ||
      newContrib.tenantId ||
      newContrib.associationId ||
      updatedCamp?.tenantId ||
      updatedCamp?.associationId ||
      donationModalCampaign?.tenantId ||
      donationModalCampaign?.associationId ||
      (activeTenantId !== 'portal' ? activeTenantId : 'tenant_nour');

    const taggedContrib: CampaignContribution = {
      ...newContrib,
      tenantId: targetTenantId,
      associationId: targetTenantId,
    };

    // 2. Save campaign contributions for beneficiary association ONLY
    const currentCampContribs = getStoredCampaignContributions(targetTenantId);
    const updatedCampContribs = [
      taggedContrib,
      ...currentCampContribs.filter((c) => c.id !== taggedContrib.id),
    ];
    saveCampaignContributions(updatedCampContribs, targetTenantId);
    if (activeTenantId === targetTenantId) {
      setCampaignContributions(updatedCampContribs);
    }

    // 3. Recalculate campaigns for beneficiary association ONLY
    const currentCamps = getStoredCampaigns(targetTenantId);
    let listToRecalc = currentCamps;
    if (updatedCamp) {
      listToRecalc = currentCamps.map((c) =>
        c.id === updatedCamp.id ? { ...updatedCamp, tenantId: targetTenantId, associationId: targetTenantId } : c
      );
    }
    const recalculated = recalculateCampaignsFromContributions(listToRecalc, updatedCampContribs);
    saveCampaigns(recalculated, targetTenantId);
    if (activeTenantId === targetTenantId) {
      setCampaigns(recalculated);
    }

    // Sync remote for beneficiary association
    campaignsApi.saveCampaigns(recalculated, targetTenantId).catch(console.error);
    campaignsApi.saveContributions(updatedCampContribs, targetTenantId).catch(console.error);

    // 4. CRITICAL: Register donation in "سجل المساهمات والانخراطات" (Contributions & Subscriptions ledger)
    // AND in general financial operations ledger & update balance for beneficiary association ATOMICALLY!
    const newOpId = `op-camp-${taggedContrib.id}`;
    const memberContribId = `contrib-don-${taggedContrib.id}`;

    const currentMemberContribs = getStoredContributions(targetTenantId);
    const alreadyRegistered = currentMemberContribs.some(
      (c) => c.id === memberContribId || c.financialOperationId === newOpId
    );

    let updatedMemberContribs = currentMemberContribs;
    const cleanProofUrl = taggedContrib.proofImageUrl || taggedContrib.receiptUrl || undefined;
    if (!alreadyRegistered) {
      const newMemberContribution: MemberContribution = {
        id: memberContribId,
        memberId: taggedContrib.isAnonymous ? 'anonymous-donor' : `donor-${Date.now().toString(36)}`,
        memberCode: taggedContrib.isAnonymous ? 'فاعل خير' : 'متبرع',
        memberName: taggedContrib.donorName || 'فاعل خير',
        amount: Number(taggedContrib.amount),
        date: taggedContrib.date || new Date().toISOString().slice(0, 10),
        time: taggedContrib.time || new Date().toTimeString().slice(0, 8),
        createdAt: taggedContrib.createdAt || new Date().toISOString(),
        status: 'pending', // تلقائياً «قيد المراجعة» لعمليات التبرع الجديدة
        isPaid: false,
        paymentStatus: 'pending',
        category: 'donation',
        paymentMethod: (taggedContrib.paymentMethod as any) || 'bank_transfer',
        notes: `تبرع لحملة: ${taggedContrib.campaignTitle}${taggedContrib.notes ? ` - ${taggedContrib.notes}` : ''}`,
        financialOperationId: newOpId,
        contributionTypeId: taggedContrib.contributionTypeId,
        contributionTypeName: taggedContrib.contributionTypeName,
        tenantId: targetTenantId,
        associationId: targetTenantId,
        campaignId: taggedContrib.campaignId,
        campaignTitle: taggedContrib.campaignTitle,
        donorPhone: taggedContrib.donorPhone,
        isAnonymous: taggedContrib.isAnonymous,
        proofImageUrl: cleanProofUrl,
        receiptUrl: cleanProofUrl,
      };
      updatedMemberContribs = [newMemberContribution, ...currentMemberContribs];
    } else if (cleanProofUrl) {
      updatedMemberContribs = currentMemberContribs.map((c) =>
        c.id === memberContribId || c.financialOperationId === newOpId
          ? { ...c, proofImageUrl: cleanProofUrl, receiptUrl: cleanProofUrl }
          : c
      );
    }

    const currentOps = getStoredOperations(targetTenantId);
    const opAlreadyExists = currentOps.some((op) => op.id === newOpId);
    let updatedOps = currentOps;
    if (!opAlreadyExists && Number(taggedContrib.amount) > 0) {
      const newOperation: FinancialOperation = {
        id: newOpId,
        code: `OP-${new Date().getFullYear()}-${String(currentOps.length + 1).padStart(3, '0')}`,
        type: 'income',
        category: 'donation',
        title: `تبرع لحملة: ${taggedContrib.campaignTitle} (${taggedContrib.donorName})`,
        description: `مساهمة (${taggedContrib.contributionTypeName || 'تبرع مالي'}) - طريقة الدفع: ${taggedContrib.paymentMethod || 'نقداً'}`,
        amount: Number(taggedContrib.amount),
        date: taggedContrib.date || new Date().toISOString().slice(0, 10),
        paymentMethod: (taggedContrib.paymentMethod as any) || 'bank_transfer',
        status: 'pending',
        isPaid: false,
        paymentStatus: 'pending',
        proofUrls: cleanProofUrl ? [cleanProofUrl] : undefined,
        addedBy: taggedContrib.donorName || 'فاعل خير',
        createdAt: new Date().toISOString(),
        tenantId: targetTenantId,
        associationId: targetTenantId,
      };
      updatedOps = [newOperation, ...currentOps];
    } else if (cleanProofUrl) {
      updatedOps = currentOps.map((op) =>
        op.id === newOpId ? { ...op, proofUrls: [cleanProofUrl] } : op
      );
    }

    const reconciled = reconcileUnpaidContributionDeductions(
      updatedMemberContribs,
      updatedOps,
      targetTenantId
    );

    if (activeTenantId === targetTenantId) {
      setContributions(reconciled.reconciledContributions);
      setOperations(reconciled.reconciledOperations);
    }

    saveContributionsAndOperations(
      reconciled.reconciledContributions,
      reconciled.reconciledOperations,
      targetTenantId,
      reconciled.removedOperationIds
    ).catch(console.error);

    // 6. Audit log for beneficiary association
    const targetSettings = getStoredSettings(targetTenantId);
    const targetCurrLabel = getCurrencyLabel(resolveAssociationCurrency(targetSettings), lang);
    const updatedLogs = addAuditLog(
      'create',
      'campaign_contribution',
      `تسجيل مساهمة تبرع جديدة لحملة "${taggedContrib.campaignTitle}" من المتبرع (${taggedContrib.donorName}) بمبلغ ${taggedContrib.amount} ${targetCurrLabel}`,
      taggedContrib.donorName,
      undefined,
      undefined,
      targetTenantId
    );
    if (activeTenantId === targetTenantId) {
      setAuditLogs(updatedLogs);
    }

    addToast('success', `تقبل الله تبرعك بمبلغ ${taggedContrib.amount} ${targetCurrLabel} بنجاح! جزاكم الله خيراً.`);
  };

  // Sub-Admins Handlers
  const handleUpdateSubAdmins = (updated: SubAdmin[], skipServerSync: boolean = false) => {
    const isSuper = Boolean(
      currentAdminSession &&
        currentAdminSession.type !== 'sub_admin' &&
        currentAdminSession.role !== 'secondary_admin' &&
        (currentAdminSession.type === 'super_admin' ||
          currentAdminSession.role === 'main_admin' ||
          currentAdminSession.isMasterPlatformAdmin === true)
    );
    if (!isSuper) {
      addToast('error', 'عفواً، إدارة وتعديل حسابات الأدمن مخصصة حصرياً للأدمن الرئيسي.');
      return;
    }
    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? currentTenant?.id || MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;
    setSubAdmins(updated);
    saveSubAdmins(updated, !skipServerSync, cleanTenant);
    if (!skipServerSync) {
      apiSyncSubAdmins(updated, currentAdminSession).catch((err) => {
        console.warn('Sync sub-admins to server failed:', err);
      });
    }
  };

  const handleAdminLogout = (redirectToLogin: boolean = true) => {
    const effectiveTenantId =
      !activeTenantId || activeTenantId === 'portal'
        ? currentTenant?.id || MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;

    if (currentAdminSession) {
      const updatedLogs = addAuditLog(
        'logout',
        'auth',
        `تسجيل الخروج من لوحة التحكم الإدارية: ${currentAdminSession.fullName}`,
        currentAdminSession.fullName,
        currentAdminSession.type,
        currentAdminSession.phone,
        effectiveTenantId
      );
      setAuditLogs(updatedLogs);
      if (currentAdminSession.tenantId && currentAdminSession.tenantId !== effectiveTenantId) {
        clearCurrentAdminSession(currentAdminSession.tenantId);
        saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, currentAdminSession.tenantId);
      }
    }

    firestoreSyncService.logout().catch(console.warn);
    clearCurrentAdminSession(effectiveTenantId);
    saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, effectiveTenantId);
    clearTenantAuthToken(effectiveTenantId);
    clearMasterAuthToken();
    setBoardMembers([]);
    clearStoredBoardMembersCache(effectiveTenantId);
    resetAllClientCachesOnAuthChange({ clearLocalDataCache: true, preserveLanguage: true });
    saveData(KEYS.ROLE, 'member');
    setCurrentAdminSession(null);
    setServerBalanceAccess(null);
    setRole('member');
    setActiveTab('home');
    dispatchAuthoritativeResyncEvent('admin_logout');

    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('tab');
        url.searchParams.delete('admin');
        url.searchParams.delete('adminTab');
        url.searchParams.delete('section');
        if (url.hash && url.hash.toLowerCase().includes('admin')) {
          url.hash = '';
        }
        window.history.replaceState({}, '', url.toString());
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {}
    }

    if (redirectToLogin) {
      setIsAdminAuthOpen(true);
    }

    addToast('info', 'تم تسجيل الخروج بنجاح وإنهاء الجلسة الحالية بشكل آمن.');
  };

  // Multi-Tenant Platform Switching & Navigation
  const switchTenant = (
    newTenantId: string, 
    fromDonations?: boolean, 
    targetTenant?: AssociationTenant,
    openAdminPanel?: boolean,
    skipHistoryPush?: boolean
  ) => {
    if (fromDonations) {
      setReturnToDonations(true);
      try {
        sessionStorage.setItem('nav_from_donations', 'true');
      } catch {}
    } else if (fromDonations === false) {
      setReturnToDonations(false);
      try {
        sessionStorage.removeItem('nav_from_donations');
      } catch {}
    }

    if (targetTenant) {
      const all = getAllTenants();
      const existingIdx = all.findIndex((t) => t.id === targetTenant.id);
      let updated: AssociationTenant[];
      if (existingIdx >= 0) {
        updated = all.map((t) => (t.id === targetTenant.id ? { ...t, ...targetTenant } : t));
      } else {
        updated = [targetTenant, ...all];
      }
      saveAllTenants(updated);
    }

    if (!skipHistoryPush && typeof window !== 'undefined') {
      if (newTenantId !== 'portal') {
        try {
          sessionStorage.removeItem('explicit_portal_navigation');
          const resolvedTenantObj =
            targetTenant || getAllTenants().find((t) => t.id === newTenantId);
          const isPublicShowcaseWithSlug =
            Boolean(resolvedTenantObj?.isVisibleOnPublicPortal) &&
            Boolean(resolvedTenantObj?.slug) &&
            /^[a-zA-Z0-9_-]{2,64}$/.test(resolvedTenantObj!.slug);
          let nextUrl: string;
          if (newTenantId === MASTER_TEMPLATE_TENANT_ID) {
            nextUrl = '/association/nour';
          } else if (isPublicShowcaseWithSlug) {
            nextUrl = `/association/${encodeURIComponent(resolvedTenantObj!.slug)}`;
          } else {
            const url = new URL(window.location.origin + '/');
            url.searchParams.set('tenant', newTenantId);
            nextUrl = `${url.pathname}${url.search}`;
          }
          const currentFull = `${window.location.pathname}${window.location.search}`;
          if (currentFull !== nextUrl) {
            window.history.pushState({ tenantId: newTenantId }, '', nextUrl);
          }
        } catch {}
      } else {
        try {
          sessionStorage.setItem('explicit_portal_navigation', 'true');
          setActivePublicPage('home');
          if (!fromDonations) {
            setIsDonationsPageOpenInPortal(false);
          }
          const currentFull = `${window.location.pathname}${window.location.search}`;
          if (currentFull !== '/') {
            window.history.pushState({ tenantId: 'portal', publicPage: 'home' }, '', '/');
          }
        } catch {}
      }
    }

    setActiveTenantId(newTenantId);
    setActiveTenantIdState(newTenantId);
    setTenantsVersion((v) => v + 1);
    setIsMasterAdminOpen(false);
    setIsMemberAuthOpen(false);
    setIsMemberRegistrationOpen(false);
    setHighlightedCampaignId(null);
    setServerBalanceAccess(null);

    if (newTenantId === 'portal') {
      setLoggedInMember(null);
      setActiveTab('home');
    }

    // Reload all tenant-isolated data into React state (syncBackend = false so local cache doesn't overwrite server before loadTenantRecordsAndPolls completes)
    const tenantMembers = getStoredMembers(newTenantId);
    setBoardMembers(getStoredBoardMembers(newTenantId));
    const tenantContribs = getStoredContributions(newTenantId);
    const tenantOps = getStoredOperations(newTenantId);
    const { reconciledOperations, reconciledContributions, didUpdate } = reconcileMemberFinancialOperations(
      tenantMembers,
      tenantOps,
      tenantContribs,
      newTenantId
    );
    if (didUpdate) {
      saveOperations(reconciledOperations, newTenantId, false);
      saveContributions(reconciledContributions, newTenantId, false);
      setMembers(tenantMembers);
      setContributions(reconciledContributions);
      setOperations(reconciledOperations);
    } else {
      setMembers(tenantMembers);
      setContributions(tenantContribs);
      setOperations(tenantOps);
    }
    const localActs = getStoredActivities(newTenantId);
    setActivities(localActs);
    apiFetchActivitiesWithMeta(newTenantId).then((remote) => {
      const deletedIds = getDeletedActivityIds(newTenantId);
      if (remote && Array.isArray(remote.activities)) {
        const cleanRemote = remote.activities.filter((a) => !deletedIds.includes(a.id));
        setActivities(cleanRemote);
        saveActivities(cleanRemote, false, newTenantId);
      }
    }).catch(console.warn);
    setAuditLogs(getStoredAuditLogs(newTenantId));
    const tenantSubAdmins = getStoredSubAdmins(newTenantId);
    setSubAdmins(tenantSubAdmins);
    const newSettings = getStoredSettings(newTenantId);
    setSettings(newSettings);
    applyStoreTheme(newSettings.themeColors);
    apiFetchSettingsWithMeta(newTenantId).then((remote) => {
      if (remote && remote.settings) {
        const resolvedBank = resolveEffectiveBankSettings(remote.settings, targetTenant || newSettings);
        const safeSettings: AssociationSettings = {
          ...remote.settings,
          ribBank: resolvedBank.ribBank,
          ibanBank: resolvedBank.ibanBank,
          bankName: resolvedBank.bankName,
          associationDomains: normalizeAssociationDomains(
            remote.settings.associationDomains ?? newSettings.associationDomains
          ),
        };
        setSettings(safeSettings);
        saveSettings(safeSettings, false, newTenantId);
        applyStoreTheme(safeSettings.themeColors);
      }
    }).catch(console.warn);
    setRegistrationFields(getStoredRegistrationFields(newTenantId));
    setMemberCardSettings(getStoredMemberCardSettings(newTenantId));
    setUIElements(getStoredUIElements(newTenantId));
    fetchUIElementsApi(newTenantId).then((backendElements) => {
      if (backendElements && Array.isArray(backendElements) && backendElements.length > 0) {
        const normalized = normalizeUIElementsGatewayMembers(backendElements);
        setUIElements(normalized);
        saveUIElements(normalized, newTenantId, false);
      }
    }).catch(console.error);
    setPolls(getStoredPolls(newTenantId));
    apiFetchPolls(newTenantId).then((res) => {
      if (res.success && Array.isArray(res.polls)) {
        setPolls(res.polls);
      }
    }).catch(console.error);
    setCampaigns(getStoredCampaigns(newTenantId));
    setCampaignContributions(getStoredCampaignContributions(newTenantId));
    setContributionTypes(getStoredContributionTypes(newTenantId));
    campaignsApi.getCampaigns(newTenantId).then(async (camps) => {
      const deletedIds = new Set(getDeletedCampaignIds(newTenantId));
      let finalCamps = (camps || []).filter((c) => c && c.id && !deletedIds.has(c.id));
      const [fsCamps, fsContribs] = await Promise.all([
        firestoreSyncService.fetchCampaignsFromFirestore(newTenantId).catch(() => []),
        firestoreSyncService.fetchCampaignContributionsFromFirestore(newTenantId).catch(() => []),
      ]);
      if (fsCamps && fsCamps.length > 0) {
        const byId = new Map<string, DonationCampaign>();
        for (const c of finalCamps) byId.set(c.id, c);
        for (const fc of fsCamps) {
          if (!fc || !fc.id || deletedIds.has(fc.id)) continue;
          const existing = byId.get(fc.id);
          if (!existing) {
            byId.set(fc.id, fc);
          } else {
            const eTime = existing.updatedAt ? Date.parse(existing.updatedAt) || 0 : 0;
            const fTime = fc.updatedAt ? Date.parse(fc.updatedAt) || 0 : 0;
            const primary = fTime >= eTime ? fc : existing;
            const secondary = fTime >= eTime ? existing : fc;
            byId.set(fc.id, {
              ...secondary,
              ...primary,
              coverImage: primary.coverImage || secondary.coverImage || '',
              videoUrl: primary.videoUrl || (eTime === fTime ? secondary.videoUrl : undefined),
            });
          }
        }
        finalCamps = Array.from(byId.values());
      }
      if (getActiveTenantId() !== newTenantId) return;
      if (finalCamps.length === 0 && deletedIds.size === 0) {
        finalCamps = getStoredCampaigns(newTenantId);
      }
      const contribsToUse =
        fsContribs && fsContribs.length > 0
          ? fsContribs
          : getStoredCampaignContributions(newTenantId);
      if (fsContribs && fsContribs.length > 0) {
        setCampaignContributions(fsContribs);
        saveCampaignContributions(fsContribs, newTenantId);
      }
      if (finalCamps.length > 0 || deletedIds.size > 0) {
        const recalculated = recalculateCampaignsFromContributions(
          finalCamps,
          contribsToUse,
          Boolean(fsContribs && fsContribs.length > 0)
        );
        setCampaigns(recalculated);
        saveCampaigns(recalculated, newTenantId, false);
      }
    }).catch(() => {});

    if (openAdminPanel) {
      // Super Admin entering association control panel directly from Master Platform Admin
      const masterSession = getMasterAdminSession();
      const superAdminSession: CurrentAdminSession = {
        type: 'super_admin',
        role: 'main_admin',
        fullName: masterSession?.fullName || 'الأدمن الرئيسي (الإدارة العامة للمنصة)',
        phone: masterSession?.phone || '0661000001',
        tenantId: newTenantId,
        isMasterPlatformAdmin: true,
      };
      const all = getAllTenants();
      const assoc = all.find((t) => t.id === newTenantId) || targetTenant;
      saveCurrentAdminSession(superAdminSession, newTenantId);
      saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, superAdminSession, newTenantId);
      saveData(KEYS.ROLE, 'admin');
      setCurrentAdminSession(superAdminSession);
      setRole('admin');
      setActiveTab('admin');
      setLoggedInMember(null);

      const assocName = getLocalizedAssociationName(assoc, lang) || tr('الجمعية');
      applyAssociationDefaultLanguageIfAuto(
        assoc?.defaultLanguage || newSettings.defaultLanguage,
        assoc?.country || newSettings.country
      );
      addToast('success', `تم الدخول إلى لوحة تحكم «${assocName}» بصلاحيات الأدمن الرئيسي بنجاح.`);
    } else if (newTenantId === 'portal') {
      setLoggedInMember(null);
      setActiveTab('home');
      setRole('member');
    } else {
      const all = getAllTenants();
      const assoc = all.find((t) => t.id === newTenantId) || targetTenant;
      const isTenantRestricted = Boolean(assoc && assoc.status !== 'active');
      if (assoc && (assoc.status === 'pending_subscription' || assoc.status === 'pending_activation')) {
        applyAssociationDefaultLanguageIfAuto(
          assoc.defaultLanguage || newSettings.defaultLanguage,
          assoc.country || newSettings.country
        );
      }
      const storedMemberId = !isTenantRestricted ? getStoredLoggedInMemberId(newTenantId) : null;
      let resolvedMember: Member | null = null;
      if (storedMemberId) {
        const mems = getStoredMembers(newTenantId);
        resolvedMember =
          mems.find(
            (x) =>
              x.id === storedMemberId &&
              x.status === 'active' &&
              (!x.tenantId || x.tenantId === newTenantId)
          ) || null;
      }

      if (resolvedMember) {
        // Active Member session: strictly isolate from Admin session and direct to general public interface
        setLoggedInMember(resolvedMember);
        setCurrentAdminSession(null);
        setRole('member');
        saveData(KEYS.ROLE, 'member');
        setBoardMembers(getStoredBoardMembers(newTenantId));
        setActiveTab('home');
      } else {
        setLoggedInMember(null);
        const newAdminSession = !isTenantRestricted ? getStoredCurrentAdminSession(newTenantId) : null;
        const isAdminValid = isValidAdminSessionForTenant(newAdminSession, 'admin', newTenantId, tenantSubAdmins);
        setCurrentAdminSession(isAdminValid ? newAdminSession : null);
        if (!isAdminValid || isTenantRestricted) {
          setBoardMembers([]);
          clearStoredBoardMembersCache(newTenantId);
        } else {
          setBoardMembers(getStoredBoardMembers(newTenantId));
        }
        setActiveTab('home');
        setRole(isAdminValid && !isTenantRestricted ? 'admin' : 'member');
      }
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDirectDonateToAssociation = (assoc: AssociationTenant) => {
    if (assoc.status !== 'active') {
      addToast('error', 'لا يمكن عرض أو استخدام هذه المنصة قبل تسديد الاشتراك وتفعيلها من طرف الإدارة العامة.');
      return;
    }
    // 1. Immediately switch tenant context with fromDonations = true
    switchTenant(assoc.id, true, assoc);

    // 2. Resolve or initialize campaigns for this specific association
    let assocCampaigns = getStoredCampaigns(assoc.id);
    let targetCampaign = assocCampaigns.find((c) => c.status === 'active' || !c.status);

    if (!targetCampaign) {
      if (assocCampaigns.length > 0) {
        targetCampaign = assocCampaigns[0];
      } else {
        targetCampaign = {
          id: `camp_${assoc.id}_general`,
          title: `دعم ومساندة مشاريع ${assoc.name}`,
          description: `المساهمة في تمويل المشاريع الخيرية والتنموية والأنشطة الإنسانية لجمعية ${assoc.name}.`,
          targetProject: 'مشاريع وأنشطة الجمعية الخيرية',
          targetAmount: 50000,
          collectedAmount: 0,
          progressPercentage: 0,
          coverImage: assoc.logoUrl || assoc.bannerImageUrl || 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
          startDate: new Date().toISOString().slice(0, 10),
          endDate: '',
          status: 'active',
          allowOverfunding: true,
          isVisibleOnStore: true,
          createdAt: new Date().toISOString(),
          tenantId: assoc.id,
          associationId: assoc.id,
          associationName: assoc.name,
        };
        assocCampaigns = [targetCampaign];
        saveCampaigns(assocCampaigns, assoc.id);
        setCampaigns(assocCampaigns);
        campaignsApi.saveCampaigns(assocCampaigns, assoc.id).catch(console.error);
      }
    }

    const boundCampaign: DonationCampaign = {
      ...targetCampaign,
      tenantId: assoc.id,
      associationId: assoc.id,
      associationName: assoc.name,
    };

    // 3. Open donation modal bound strictly to this association and campaign
    setDonationModalCampaign(boundCampaign);

    // 4. Update browser URL history for bookmarking & routing
    try {
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('portal');
        url.searchParams.delete('view');
        url.searchParams.set('tenant', assoc.id);
        url.searchParams.set('donate', 'true');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {}

    // 5. Smoothly scroll down to the campaigns section
    setTimeout(() => {
      const campSec = document.getElementById('campaigns-section');
      if (campSec) {
        campSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 250);
  };

  // Support direct URL deep linking with ?tenant=...&donate=true
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('donate') === 'true' && activeTenantId !== 'portal') {
          const all = getAllTenants();
          const target = all.find((t) => t.id === activeTenantId);
          if (target && target.status === 'active') {
            handleDirectDonateToAssociation(target);
          }
        }
      } catch {}
    }
  }, []);

  // Support direct shared campaign URL deep linking (?tenant=...&campaignId=...)
  useEffect(() => {
    if (!highlightedCampaignId || !activeTenantId || activeTenantId === 'portal') return;
    if (activeTab !== 'home') {
      setActiveTab('home');
      return;
    }

    let attempts = 0;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const tryScroll = () => {
      const cardEl = document.getElementById(`campaign-card-${highlightedCampaignId}`);
      if (cardEl) {
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        clearTimer = setTimeout(() => {
          setHighlightedCampaignId((prev) => (prev === highlightedCampaignId ? null : prev));
        }, 6000);
        return true;
      }
      return false;
    };

    if (tryScroll()) {
      return () => {
        if (clearTimer) clearTimeout(clearTimer);
      };
    }

    const interval = setInterval(() => {
      attempts += 1;
      if (tryScroll() || attempts >= 15) {
        clearInterval(interval);
      }
    }, 250);

    return () => {
      clearInterval(interval);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [highlightedCampaignId, activeTenantId, activeTab, campaigns.length]);

  const handleSwitchToTenantFromMasterAdmin = (tenantId: string, openAdminPanel?: boolean) => {
    setReturnToDonations(false);
    try {
      sessionStorage.removeItem('nav_from_donations');
    } catch {}
    switchTenant(tenantId, false, undefined, openAdminPanel ?? false);
  };

  const handleBackToDonations = () => {
    try {
      sessionStorage.setItem('explicit_portal_navigation', 'true');
      if (typeof window !== 'undefined') {
        const currentFull = `${window.location.pathname}${window.location.search}`;
        if (currentFull !== '/donations') {
          window.history.pushState({ tenantId: 'portal', publicPage: 'donations', donations: true }, '', '/donations');
        }
      }
    } catch {}
    setActiveTenantId('portal');
    setActiveTenantIdState('portal');
    setLoggedInMember(null);
    setIsMemberAuthOpen(false);
    setIsMemberRegistrationOpen(false);
    setActiveTab('home');
    setActivePublicPage('donations');
    setIsDonationsPageOpenInPortal(true);
    setIsMasterAdminOpen(false);
    setReturnToDonations(true);
    try {
      sessionStorage.setItem('nav_from_donations', 'true');
    } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToPortal = () => {
    try {
      sessionStorage.setItem('explicit_portal_navigation', 'true');
      if (typeof window !== 'undefined') {
        const currentFull = `${window.location.pathname}${window.location.search}`;
        if (currentFull !== '/') {
          window.history.pushState({ tenantId: 'portal', publicPage: 'home' }, '', '/');
        }
      }
    } catch {}
    setActiveTenantId('portal');
    setActiveTenantIdState('portal');
    setLoggedInMember(null);
    setIsMemberAuthOpen(false);
    setIsMemberRegistrationOpen(false);
    setActiveTab('home');
    setActivePublicPage('home');
    setIsDonationsPageOpenInPortal(false);
    setIsMasterAdminOpen(false);
    setIsMasterAdminAuthModalOpen(false);
    setReturnToDonations(false);
    try {
      sessionStorage.removeItem('nav_from_donations');
    } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAssociationLoginSuccess = (
    tenant: AssociationTenant,
    session: CurrentAdminSession | null,
    userRole: UserRole,
    member?: Member
  ) => {
    setIsAssociationLoginOpen(false);
    const freshTenant = getTenantById(tenant.id) || tenant;
    if (freshTenant.status === 'inactive') {
      clearCurrentAdminSession(freshTenant.id);
      setCurrentAdminSession(null);
      setRole('member');
      setActiveTab('home');
      switchTenant(freshTenant.id, false, freshTenant);
      addToast('error', `منصة «${freshTenant.name}» معطلة مؤقتاً من طرف الإدارة العامة.`);
      return;
    }

    // 1. Block member login attempts via Main Portal / AssociationLoginModal
    if (userRole === 'member' || (!session && member)) {
      if (freshTenant?.id) {
        clearLoggedInMemberId(freshTenant.id);
        clearTenantAuthToken(freshTenant.id);
      }
      setLoggedInMember(null);
      addToast(
        'error',
        'عذراً، لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية. يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».'
      );
      return;
    }

    if (!session) return;

    // 2. Authenticated as an Association Owner or Sub-Admin: clear any member session or master admin state and store tenant-scoped admin session
    setIsMasterAdminOpen(false);
    clearLoggedInMemberId(freshTenant.id);
    setLoggedInMember(null);
    const scopedSession: CurrentAdminSession = {
      ...session,
      tenantId: freshTenant.id,
      isMasterPlatformAdmin: false,
    };
    saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, scopedSession, freshTenant.id);
    saveCurrentAdminSession(scopedSession, freshTenant.id);

    if (freshTenant.status === 'pending_subscription') {
      setCurrentAdminSession(null);
      setRole('member');
      setActiveTab('home');
      applyAssociationDefaultLanguageIfAuto(freshTenant.defaultLanguage, freshTenant.country);
      switchTenant(freshTenant.id, false, freshTenant);
      addToast('info', `منصة «${freshTenant.name}» في حالة «في انتظار الدفع». يرجى تسديد مبلغ الاشتراك المطلوب لتفعيل المنصة.`);
      return;
    }

    if (freshTenant.status === 'pending_activation') {
      setCurrentAdminSession(null);
      setRole('member');
      setActiveTab('home');
      applyAssociationDefaultLanguageIfAuto(freshTenant.defaultLanguage, freshTenant.country);
      switchTenant(freshTenant.id, false, freshTenant);
      addToast('info', `منصة «${freshTenant.name}» في حالة «في انتظار التفعيل». سيتم السماح بالدخول إلى لوحة الإدارة فور التحقق من الدفع وموافقة الإدارة العامة.`);
      return;
    }

    clearAllLocalMutationGuards();
    saveData(KEYS.ROLE, 'admin');
    applyAssociationDefaultLanguageIfAuto(freshTenant.defaultLanguage, freshTenant.country);
    switchTenant(freshTenant.id, false, freshTenant);
    if (scopedSession.type === 'sub_admin' && scopedSession.subAdmin) {
      const currentSubs = getStoredSubAdmins(freshTenant.id);
      const nextSubs = currentSubs.some((s) => s.id === scopedSession.subAdmin!.id)
        ? currentSubs.map((s) => (s.id === scopedSession.subAdmin!.id ? { ...s, ...scopedSession.subAdmin! } : s))
        : [scopedSession.subAdmin, ...currentSubs];
      setSubAdmins(nextSubs);
      saveSubAdmins(nextSubs, false, freshTenant.id);
    }
    setLoggedInMember(null);
    setRole('admin');
    setCurrentAdminSession(scopedSession);
    setActiveTab('admin');
    dispatchAuthoritativeResyncEvent('association_admin_login');
    addToast('success', `مرحباً بك يا ${scopedSession.fullName}! تم توجيهك إلى لوحة إدارة منصة «${freshTenant.name}» بنجاح.`);
  };

  // Member Authentication States
  const [isMemberAuthOpen, setIsMemberAuthOpen] = useState(false);
  const [isMemberRegistrationOpen, setIsMemberRegistrationOpen] = useState(false);

  // Ensure registrationFields is always up-to-date whenever the registration modal opens
  useEffect(() => {
    if (!isMemberRegistrationOpen) return;
    const rawActive = getActiveTenantId();
    const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
    setRegistrationFields(getStoredRegistrationFields(currentActive));
    syncTenantRecordsFromBackend(currentActive)
      .then((res) => {
        if (res?.registrationFields && Array.isArray(res.registrationFields) && res.registrationFields.length > 0) {
          setRegistrationFields(ensureMandatoryPasswordFields(res.registrationFields));
        }
      })
      .catch(() => {});
  }, [isMemberRegistrationOpen, activeTenantId]);

  const [loggedInMember, setLoggedInMember] = useState<Member | null>(() => {
    const initialTenant = resolveTenantIdFromUrl();
    if (!initialTenant || initialTenant === 'portal') return null;
    const storedId = getStoredLoggedInMemberId(initialTenant);
    if (!storedId) return null;
    const initialMembers = getStoredMembers(initialTenant);
    const found = initialMembers.find(
      (m) =>
        m.id === storedId &&
        m.status === 'active' &&
        (!m.tenantId || m.tenantId === initialTenant)
    );
    return found || null;
  });

  const canAccessBoardMembers = Boolean(
    (!loggedInMember && isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins)) ||
    (loggedInMember && loggedInMember.status === 'active')
  );

  const canAccessLedger = Boolean(
    (role === 'admin' && isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins) &&
     (currentAdminSession?.type !== 'sub_admin' || checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canView').allowed)) ||
    (currentAdminSession?.isMasterPlatformAdmin === true) ||
    (loggedInMember &&
     loggedInMember.status === 'active' &&
     (!loggedInMember.tenantId || loggedInMember.tenantId === activeTenantId))
  );

  // Strict identity-verified financial balance visibility:
  // ONLY authorized association/platform admins OR verified active association board members may view financial balances.
  const isVerifiedAdminForBalance = Boolean(
    (!loggedInMember && isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins)) ||
    (!loggedInMember && role === 'admin' && currentAdminSession?.isMasterPlatformAdmin === true)
  );

  const isLoggedInBoardMember = useMemo(() => {
    if (!loggedInMember || loggedInMember.status !== 'active') return false;
    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;
    if (loggedInMember.tenantId && loggedInMember.tenantId !== cleanTenant) return false;
    // Fail-closed: ONLY trust backend-verified accessCapabilities for board member balance visibility
    return Boolean(
      serverBalanceAccess &&
        serverBalanceAccess.tenantId === cleanTenant &&
        serverBalanceAccess.isBoardMember &&
        serverBalanceAccess.canViewFinancialBalance
    );
  }, [loggedInMember, activeTenantId, serverBalanceAccess]);

  const canViewFinancialBalance = Boolean(isVerifiedAdminForBalance || isLoggedInBoardMember);

  // Keep loggedInMember synced with members list updates & enforce strict portal/tenant isolation
  useEffect(() => {
    if (!activeTenantId || activeTenantId === 'portal') {
      if (loggedInMember) {
        setLoggedInMember(null);
      }
      if (isMemberAuthOpen) {
        setIsMemberAuthOpen(false);
      }
      if (activeTab === 'my-account') {
        setActiveTab('home');
      }
      return;
    }

    const cleanTenant = activeTenantId;

    if (loggedInMember) {
      if (loggedInMember.tenantId && loggedInMember.tenantId !== cleanTenant) {
        setLoggedInMember(null);
        clearLoggedInMemberId(cleanTenant);
        clearTenantAuthToken(cleanTenant);
        if (activeTab === 'my-account') {
          setActiveTab('home');
        }
        return;
      }
      const refreshed = members.find(
        (m) => m.id === loggedInMember.id && (!m.tenantId || m.tenantId === cleanTenant)
      );
      if (refreshed && refreshed.status === 'active') {
        setLoggedInMember(refreshed);
      } else if (refreshed && refreshed.status !== 'active') {
        setLoggedInMember(null);
        clearLoggedInMemberId(cleanTenant);
        clearTenantAuthToken(cleanTenant);
        setBoardMembers([]);
        clearStoredBoardMembersCache(cleanTenant);
        if (activeTab === 'my-account') {
          setActiveTab('home');
        }
        addToast('error', 'تم تعليق أو تعطيل الحساب من طرف الإدارة. تم تسجيل الخروج.');
      }
    } else if (!currentAdminSession && members.length > 0) {
      const storedId = getStoredLoggedInMemberId(cleanTenant);
      if (storedId) {
        const found = members.find(
          (m) =>
            m.id === storedId &&
            m.status === 'active' &&
            (!m.tenantId || m.tenantId === cleanTenant)
        );
        if (found) {
          setLoggedInMember(found);
        }
      }
    }
  }, [members, activeTenantId]);

  // System-level Authorization & Direct-URL Guard:
  // Strictly prevent any Member or non-admin from accessing the Admin Control Panel,
  // and prevent accessing member-only routes/modals on the Main Platform Portal.
  useEffect(() => {
    const cleanUrlAdminParams = () => {
      if (typeof window === 'undefined') return;
      try {
        const url = new URL(window.location.href);
        let modified = false;
        if (url.searchParams.get('tab') === 'admin') {
          url.searchParams.delete('tab');
          modified = true;
        }
        if (url.searchParams.has('admin')) {
          url.searchParams.delete('admin');
          modified = true;
        }
        if (url.hash && url.hash.toLowerCase().includes('admin')) {
          url.hash = '';
          modified = true;
        }
        if (modified) {
          window.history.replaceState({}, '', url.toString());
        }
      } catch {}
    };

    const cleanPortalMemberParams = () => {
      if (typeof window === 'undefined') return;
      try {
        const url = new URL(window.location.href);
        let modified = false;
        if (url.searchParams.get('tab') === 'my-account') {
          url.searchParams.delete('tab');
          modified = true;
        }
        if (url.searchParams.has('memberLogin')) {
          url.searchParams.delete('memberLogin');
          modified = true;
        }
        if (url.hash && url.hash.toLowerCase().includes('my-account')) {
          url.hash = '';
          modified = true;
        }
        if (modified) {
          window.history.replaceState({}, '', url.toString());
        }
      } catch {}
    };

    if (!activeTenantId || activeTenantId === 'portal') {
      if (loggedInMember) setLoggedInMember(null);
      if (isMemberAuthOpen) setIsMemberAuthOpen(false);
      if (activeTab === 'my-account') setActiveTab('home');
      cleanPortalMemberParams();
    }

    const hasValidAdminAccess =
      !loggedInMember &&
      isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins);

    if (!hasValidAdminAccess) {
      if (role === 'admin') {
        setRole('member');
        saveData(KEYS.ROLE, 'member');
      }
      if (activeTab === 'admin') {
        setActiveTab('home');
      }
      cleanUrlAdminParams();
    }

    const handlePopStateOrHashChange = () => {
      if (typeof window === 'undefined') return;
      try {
        const params = new URLSearchParams(window.location.search);
        const requestedTab = params.get('tab');
        if (
          (requestedTab === 'admin' || params.get('admin') === 'true' || window.location.hash.toLowerCase().includes('admin')) &&
          !hasValidAdminAccess
        ) {
          cleanUrlAdminParams();
          setActiveTab('home');
        }

        // Sync active route with browser Back / Forward navigation
        const targetTenantFromUrl = resolveTenantIdFromUrl();
        if (targetTenantFromUrl === 'portal' && requestedTab === 'my-account') {
          cleanPortalMemberParams();
          setActiveTab('home');
        }
        if (targetTenantFromUrl !== activeTenantId) {
          if (targetTenantFromUrl === 'portal') {
            setActiveTenantId('portal');
            setActiveTenantIdState('portal');
            setLoggedInMember(null);
            setIsMemberAuthOpen(false);
            setIsMemberRegistrationOpen(false);
            setActiveTab('home');
            setIsMasterAdminOpen(false);
            const routeInfo = resolveRouteInfoFromUrl(
              window.location.pathname,
              window.location.search
            );
            setActivePublicPage(routeInfo.publicPage);
            setIsDonationsPageOpenInPortal(
              routeInfo.publicPage === 'donations' || params.get('donations') === 'true'
            );
          } else {
            switchTenant(targetTenantFromUrl, false, undefined, false, true);
          }
        } else if (targetTenantFromUrl === 'portal') {
          const routeInfo = resolveRouteInfoFromUrl(
            window.location.pathname,
            window.location.search
          );
          setActivePublicPage(routeInfo.publicPage);
          setIsDonationsPageOpenInPortal(
            routeInfo.publicPage === 'donations' || params.get('donations') === 'true'
          );
        }
      } catch {}
    };

    window.addEventListener('popstate', handlePopStateOrHashChange);
    window.addEventListener('hashchange', handlePopStateOrHashChange);
    return () => {
      window.removeEventListener('popstate', handlePopStateOrHashChange);
      window.removeEventListener('hashchange', handlePopStateOrHashChange);
    };
  }, [activeTab, role, currentAdminSession, loggedInMember, activeTenantId, subAdmins, isMemberAuthOpen]);

  // Dynamic SEO title, meta tags, canonical/hreflang, JSON-LD, and private noindex enforcement are managed centrally via useSeoManager.

  const handleSelectTab = (tab: string) => {
    if (tab === 'my-account' && (!activeTenantId || activeTenantId === 'portal')) {
      setActiveTab('home');
      return;
    }
    const hasValidAdminAccess =
      !loggedInMember &&
      isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins);
    if (tab === 'admin' && !hasValidAdminAccess) {
      setActiveTab('home');
      return;
    }
    setSelectedActivityIdForView(null);
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Apply dynamic theme colors to root CSS variables and styles
  useEffect(() => {
    applyStoreTheme(settings.themeColors);
  }, [settings.themeColors]);

  // Synchronize theme across tabs/windows in real time
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'chayef_assoc_settings_v1' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed.themeColors) {
            applyStoreTheme(parsed.themeColors, { emitEvent: false });
            setSettings(prev => ({ ...prev, ...parsed }));
          }
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Genuine Real-Time Global Platform Auto-Publishing via Cloud Firestore `onSnapshot`
  // Automatically syncs platform identity/logo, portal settings, associations directory & ad campaigns
  // to all visitors and open tabs on any domain with zero manual republishing or cache clearing.
  useEffect(() => {
    const unsubscribePlatform = subscribePlatformRealtime();
    return () => {
      unsubscribePlatform();
    };
  }, []);

  // Authoritative Resync on Network Reconnect (`online`) or Auth State Transitions
  // Ensures offline/re-login sessions always reconcile from Firebase/server and never overwrite newer cloud data with stale cache.
  useEffect(() => {
    const performAuthoritativeRefresh = () => {
      clearAllLocalMutationGuards();
      const rawActive = getActiveTenantId();
      const currentActive = !rawActive || rawActive === 'portal' ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      Promise.all([
        syncTenantsFromBackend(true).catch(() => null),
        fetchPortalSettings().catch(() => null),
        apiFetchSettingsWithMeta(currentActive).catch(() => null),
        apiFetchActivitiesWithMeta(currentActive).catch(() => null),
        campaignsApi.getCampaigns(currentActive).catch(() => null),
        syncTenantRecordsFromBackend(currentActive).catch(() => null),
        apiFetchPolls(currentActive).catch(() => null),
      ]).then(([, , remoteSettings, remoteActs, remoteCamps, syncedRecords, pollsRes]) => {
        setTenantsVersion((v) => v + 1);
        if (remoteSettings?.settings) {
          setSettings((prev) => {
            const resolvedBank = resolveEffectiveBankSettings(remoteSettings.settings, prev);
            const next: AssociationSettings = {
              ...prev,
              ...remoteSettings.settings,
              ribBank: resolvedBank.ribBank,
              ibanBank: resolvedBank.ibanBank,
              bankName: resolvedBank.bankName,
              associationDomains: normalizeAssociationDomains(
                remoteSettings.settings.associationDomains ?? prev.associationDomains
              ),
            };
            saveSettings(next, false, currentActive);
            applyStoreTheme(next.themeColors);
            return next;
          });
        }
        if (remoteActs && Array.isArray(remoteActs.activities)) {
          const deletedIds = getDeletedActivityIds(currentActive);
          const cleanActs = remoteActs.activities.filter((a) => !deletedIds.includes(a.id));
          setActivities(cleanActs);
          saveActivities(cleanActs, false, currentActive);
        }
        if (Array.isArray(remoteCamps)) {
          const deletedCampIds = new Set(getDeletedCampaignIds(currentActive));
          const cleanCamps = remoteCamps.filter((c) => c && c.id && !deletedCampIds.has(c.id));
          const contribs = getStoredCampaignContributions(currentActive);
          const recalculated = recalculateCampaignsFromContributions(cleanCamps, contribs, false);
          setCampaigns(recalculated);
          saveCampaigns(recalculated, currentActive, false);
        }
        if (syncedRecords) {
          if (syncedRecords.accessCapabilities) {
            setServerBalanceAccess({
              tenantId: currentActive,
              isBoardMember: syncedRecords.accessCapabilities.isBoardMember,
              canViewFinancialBalance: syncedRecords.accessCapabilities.canViewFinancialBalance,
            });
          }
          if (Array.isArray(syncedRecords.members)) setMembers(syncedRecords.members);
          if (Array.isArray(syncedRecords.contributions)) setContributions(syncedRecords.contributions);
          if (Array.isArray(syncedRecords.operations)) {
            setOperations(calculateFinancials(syncedRecords.operations).processedOperations);
          }
          if (Array.isArray((syncedRecords as any).subAdmins)) {
            setSubAdmins((syncedRecords as any).subAdmins);
          }
          if (hasAuthorizedBoardAccessInClient(currentActive) && Array.isArray(syncedRecords.boardMembers)) {
            setBoardMembers(syncedRecords.boardMembers);
          }
        }
        if (pollsRes?.success && Array.isArray(pollsRes.polls)) {
          setPolls(pollsRes.polls);
        }
      }).catch(() => {});
    };

    const handleOnline = () => performAuthoritativeRefresh();
    const handleResyncEvent = () => performAuthoritativeRefresh();

    window.addEventListener('online', handleOnline);
    window.addEventListener('syomax:authoritative-resync', handleResyncEvent);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('syomax:authoritative-resync', handleResyncEvent);
    };
  }, [activeTenantId]);

  // Genuine Real-Time Per-Tenant Auto-Publishing via Cloud Firestore `onSnapshot`
  // Strictly isolated per `activeTenantId` — instantly pushes settings/logo/banner, activities & gallery photos,
  // donation campaigns, member profiles, board members, ledger operations, contributions, polls & UI visibility.
  useEffect(() => {
    // Public portal visitors do not need 16 per-tenant Firestore real-time listeners;
    // attach tenant streams only when actively inside an association workspace.
    if (!activeTenantId || activeTenantId === 'portal') {
      return;
    }
    const cleanTenant = activeTenantId;

    const mergeRealtimeItemsByTimestamp = <T extends { id?: string }>(
      prevList: T[],
      incomingList: T[],
      scopeKey: string,
      deletedIds?: Set<string>
    ): T[] => {
      const localGuardTs = getLocalMutationTimestamp(scopeKey);
      const prevById = new Map<string, T>();
      for (const p of Array.isArray(prevList) ? prevList : []) {
        if (p && p.id && (!deletedIds || !deletedIds.has(p.id))) prevById.set(p.id, p);
      }
      const nextById = new Map<string, T>();
      for (const inc of Array.isArray(incomingList) ? incomingList : []) {
        if (!inc || !inc.id || (deletedIds && deletedIds.has(inc.id))) continue;
        const prev = prevById.get(inc.id);
        if (!prev) {
          nextById.set(inc.id, inc);
        } else {
          const incTs = extractRecordTimestampMs(inc);
          const prevTs = Math.max(extractRecordTimestampMs(prev), localGuardTs);
          if (prevTs > 0 && (incTs <= 0 || incTs + 500 < prevTs)) {
            nextById.set(inc.id, prev);
          } else {
            nextById.set(inc.id, { ...prev, ...inc });
          }
        }
      }
      // Keep any freshly created local item whose timestamp is at/after localGuardTs and not yet in stale snapshot
      if (localGuardTs > 0) {
        for (const [id, prev] of prevById.entries()) {
          if (deletedIds && deletedIds.has(id)) continue;
          if (!nextById.has(id)) {
            const prevTs = extractRecordTimestampMs(prev);
            if (prevTs >= localGuardTs - 500) {
              nextById.set(id, prev);
            }
          }
        }
      }
      return Array.from(nextById.values());
    };

    const unsubscribeTenant = subscribeTenantRealtime(cleanTenant, {
      onSettings: (liveSettings) => {
        setSettings((prev) => {
          const liveTs = extractRecordTimestampMs(liveSettings);
          const prevTs = extractRecordTimestampMs(prev);
          if (isIncomingSnapshotStale(`tenant:${cleanTenant}:settings`, liveTs, prevTs)) {
            return prev;
          }
          const resolvedBank = resolveEffectiveBankSettings(
            liveSettings as AssociationSettings,
            prev
          );
          const merged: AssociationSettings = {
            ...prev,
            ...liveSettings,
            ribBank: resolvedBank.ribBank,
            ibanBank: resolvedBank.ibanBank,
            bankName: resolvedBank.bankName,
            associationDomains: normalizeAssociationDomains(
              liveSettings.associationDomains ?? prev.associationDomains
            ),
          };
          saveData(getScopedKey(KEYS.SETTINGS, cleanTenant), merged);
          if (merged.themeColors) {
            applyStoreTheme(merged.themeColors);
          }
          return merged;
        });
      },
      onActivities: (liveActivities) => {
        const deletedIds = new Set(getDeletedActivityIds(cleanTenant));
        const filteredLive = (liveActivities || []).filter((a) => a && a.id && !deletedIds.has(a.id));
        setActivities((prev) => {
          const merged = mergeRealtimeItemsByTimestamp(
            prev,
            filteredLive,
            `tenant:${cleanTenant}:activities`,
            deletedIds
          );
          const { activities: reconciled } = reconcileActivityExpensesWithOperations(
            merged,
            operationsRef.current,
            cleanTenant
          );
          const finalActivities = reconciled.filter((a) => a && a.id && !deletedIds.has(a.id));
          activitiesRef.current = finalActivities;
          saveActivities(finalActivities, false, cleanTenant);
          return finalActivities;
        });
      },
      onCampaigns: (liveCampaigns) => {
        const deletedIds = new Set(getDeletedCampaignIds(cleanTenant));
        const filtered = (liveCampaigns || []).filter((c) => c && c.id && !deletedIds.has(c.id));
        setCampaigns((prev) => {
          const merged = mergeRealtimeItemsByTimestamp(
            prev,
            filtered,
            `tenant:${cleanTenant}:campaigns`,
            deletedIds
          );
          const contribs = getStoredCampaignContributions(cleanTenant);
          const recalculated = recalculateCampaignsFromContributions(merged, contribs, false).filter(
            (c) => c && c.id && !deletedIds.has(c.id)
          );
          campaignsRef.current = recalculated;
          saveCampaigns(recalculated, cleanTenant, false);
          return recalculated;
        });
      },
      onMembers: (liveMembers) => {
        setMembers((prev) => {
          const merged = mergeRealtimeItemsByTimestamp(prev, liveMembers, `tenant:${cleanTenant}:members`);
          saveData(getScopedKey(KEYS.MEMBERS, cleanTenant), merged);
          setLoggedInMember((prevLogged) => {
            if (!prevLogged) return prevLogged;
            const refreshed = merged.find((m) => m.id === prevLogged.id);
            return refreshed ? { ...prevLogged, ...refreshed } : prevLogged;
          });
          return merged;
        });
      },
      onBoardMembers: canAccessBoardMembers
        ? (liveBoard) => {
            setBoardMembers((prev) => {
              const merged = mergeRealtimeItemsByTimestamp(prev, liveBoard, `tenant:${cleanTenant}:boardMembers`);
              saveData(getScopedKey(KEYS.BOARD_MEMBERS, cleanTenant), merged);
              return merged;
            });
            if (getStoredLoggedInMemberId(cleanTenant)) {
              syncTenantRecordsFromBackend(cleanTenant)
                .then((synced) => {
                  if (synced?.accessCapabilities) {
                    setServerBalanceAccess({
                      tenantId: cleanTenant,
                      isBoardMember: Boolean(synced.accessCapabilities.isBoardMember),
                      canViewFinancialBalance: Boolean(synced.accessCapabilities.canViewFinancialBalance),
                    });
                  }
                })
                .catch(() => {});
            }
          }
        : undefined,
      onOperations: (liveOps) => {
        setOperations((prev) => {
          const deletedOpSet = new Set(getDeletedOperationIds(cleanTenant));
          const localGuardTs = getLocalMutationTimestamp(`tenant:${cleanTenant}:operations`);
          const mergedById = new Map<string, FinancialOperation>();

          // STRICT APPEND-ONLY REALTIME MERGE:
          // Preserve EVERY existing non-deleted operation in `prev` so a partial or single-doc
          // Firestore snapshot NEVER wipes out previously saved income/expense operations.
          for (const p of Array.isArray(prev) ? prev : []) {
            if (!p || !p.id || deletedOpSet.has(p.id)) continue;
            if (p.isUnpaidContributionDeduction || String(p.id).startsWith('op-unpaid-deduction-')) continue;
            mergedById.set(p.id, p);
          }

          for (const inc of Array.isArray(liveOps) ? liveOps : []) {
            if (!inc || !inc.id || deletedOpSet.has(inc.id)) continue;
            if (inc.isUnpaidContributionDeduction || String(inc.id).startsWith('op-unpaid-deduction-')) continue;
            const existing = mergedById.get(inc.id);
            if (!existing) {
              mergedById.set(inc.id, inc);
            } else {
              const incTs = extractRecordTimestampMs(inc);
              const prevTs = Math.max(extractRecordTimestampMs(existing), localGuardTs);
              if (
                prevTs > 0 &&
                (incTs <= 0 || incTs < prevTs || (incTs === prevTs && inc.status !== existing.status))
              ) {
                mergedById.set(inc.id, existing);
              } else {
                mergedById.set(inc.id, { ...existing, ...inc });
              }
            }
          }

          const calculated = calculateFinancials(Array.from(mergedById.values())).processedOperations;
          saveData(getScopedKey(KEYS.OPERATIONS, cleanTenant), calculated);
          return calculated;
        });
      },
      onContributions: (liveContribs) => {
        setContributions((prev) => {
          const deletedContribSet = new Set(getDeletedContributionIds(cleanTenant));
          const localGuardTs = getLocalMutationTimestamp(`tenant:${cleanTenant}:contributions`);
          const mergedById = new Map<string, MemberContribution>();

          // STRICT NON-DESTRUCTIVE REALTIME MERGE for contributions:
          // Preserve all non-deleted existing contributions while applying newer realtime updates.
          for (const p of Array.isArray(prev) ? prev : []) {
            if (!p || !p.id || deletedContribSet.has(p.id)) continue;
            mergedById.set(p.id, p);
          }

          for (const inc of Array.isArray(liveContribs) ? liveContribs : []) {
            if (!inc || !inc.id || deletedContribSet.has(inc.id)) continue;
            const existing = mergedById.get(inc.id);
            if (!existing) {
              mergedById.set(inc.id, inc);
            } else {
              const incTs = extractRecordTimestampMs(inc);
              const prevTs = Math.max(extractRecordTimestampMs(existing), localGuardTs);
              if (
                prevTs > 0 &&
                (incTs <= 0 || incTs < prevTs || (incTs === prevTs && inc.status !== existing.status))
              ) {
                mergedById.set(inc.id, existing);
              } else {
                mergedById.set(inc.id, { ...existing, ...inc });
              }
            }
          }

          const guarded = applyPendingContributionStatusUpdates(cleanTenant, Array.from(mergedById.values()));
          saveData(getScopedKey(KEYS.CONTRIBUTIONS, cleanTenant), guarded);
          return guarded;
        });
      },
      onPolls: (livePolls) => {
        setPolls((prev) => {
          const merged = mergeRealtimeItemsByTimestamp(prev, livePolls, `tenant:${cleanTenant}:polls`);
          saveData(getScopedKey(KEYS.POLLS, cleanTenant), merged);
          return merged;
        });
      },
      onUIElements: (liveElements) => {
        setUIElements((prev) => {
          if (isIncomingSnapshotStale(`tenant:${cleanTenant}:ui_elements`, 0, Date.now())) {
            return prev;
          }
          const normalized = normalizeUIElementsGatewayMembers(liveElements);
          saveData(getScopedKey(KEYS.UI_ELEMENTS, cleanTenant), normalized);
          return normalized;
        });
      },
      onMemberCardSettings: (liveCardSettings) => {
        setMemberCardSettings((prev) => {
          const liveTs = extractRecordTimestampMs(liveCardSettings);
          const prevTs = extractRecordTimestampMs(prev);
          if (isIncomingSnapshotStale(`tenant:${cleanTenant}:member_card`, liveTs, prevTs)) {
            return prev;
          }
          const merged = { ...prev, ...liveCardSettings };
          saveData(getScopedKey(KEYS.MEMBER_CARD_SETTINGS, cleanTenant), merged);
          return merged;
        });
      },
      onRegistrationFields: (liveFields) => {
        const normalized = ensureMandatoryPasswordFields(liveFields);
        saveData(getScopedKey(KEYS.FIELDS, cleanTenant), normalized);
        setRegistrationFields(normalized);
      },
    });

    return () => {
      unsubscribeTenant();
    };
  }, [activeTenantId, canAccessBoardMembers]);

  // Enforce strict client-side data isolation for board members based on verified active membership or admin access
  useEffect(() => {
    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;

    if (!canAccessBoardMembers) {
      setBoardMembers([]);
      setServerBalanceAccess(null);
      clearStoredBoardMembersCache(cleanTenant);
      return;
    }

    const immediateCachedBoard = getStoredBoardMembers(cleanTenant);
    if (immediateCachedBoard.length > 0) {
      setBoardMembers((prev) => (prev.length > 0 ? prev : immediateCachedBoard));
    }

    let isCancelled = false;
    syncTenantRecordsFromBackend(cleanTenant)
      .then((synced) => {
        if (isCancelled) return;
        if (synced?.accessCapabilities) {
          setServerBalanceAccess({
            tenantId: cleanTenant,
            isBoardMember: synced.accessCapabilities.isBoardMember,
            canViewFinancialBalance: synced.accessCapabilities.canViewFinancialBalance,
          });
        }
        if (synced && Array.isArray(synced.boardMembers) && synced.boardMembers.length > 0) {
          setBoardMembers(synced.boardMembers);
        } else {
          const fallbackBoard = getStoredBoardMembers(cleanTenant);
          if (fallbackBoard.length > 0) {
            setBoardMembers(fallbackBoard);
          } else if (synced && Array.isArray(synced.boardMembers)) {
            setBoardMembers(synced.boardMembers);
          }
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setBoardMembers(getStoredBoardMembers(cleanTenant));
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [activeTenantId, canAccessBoardMembers, loggedInMember?.id, role]);

  // Modals States
  const [isAdminAuthOpen, setIsAdminAuthOpen] = useState(false);
  const [isAddOperationOpen, setIsAddOperationOpen] = useState(false);
  const [isAddActivityOpen, setIsAddActivityOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<ActivityItem | null>(null);
  const [isMemberFormOpen, setIsMemberFormOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);

  // Media & Receipt Modals
  const [selectedActivityIdForView, setSelectedActivityIdForView] = useState<string | null>(null);
  const [mediaModalData, setMediaModalData] = useState<{
    title: string;
    url: string;
    type: 'image' | 'video' | 'document';
    description?: string;
  } | null>(null);

  const [receiptModalData, setReceiptModalData] = useState<{
    type: 'member_card' | 'operation_receipt' | 'financial_statement';
    member?: Member;
    operation?: FinancialOperation;
  } | null>(null);

  // Notifications
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = (type: 'success' | 'error' | 'info', text: string) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Global pre-payment navigation state preservation & redirect-return verification
  const [confirmationPageConfig, setConfirmationPageConfig] = useState<PaymentConfirmationPageSettings>(
    () => normalizeConfirmationPageSettings(getPlatformSupportSettings().confirmationPage)
  );
  const [confirmationRouteStatus, setConfirmationRouteStatus] = useState<{
    mode: 'verifying' | 'unverified';
    errorMessage?: string;
  } | null>(null);
  const [globalVerifiedReturnState, setGlobalVerifiedReturnState] = useState<{
    payment: CompletedPaymentRecord;
    snapshot: PrePaymentStateSnapshot | null;
    onAfterReturn?: () => void;
    extraNote?: string;
  } | null>(null);
  const processedPaymentReturnRef = useRef<boolean>(false);
  const preConfirmationOriginPathRef = useRef<string | null>(null);

  useEffect(() => {
    syncPlatformSupportSettingsFromBackend(false)
      .then((synced) => {
        if (synced?.confirmationPage) {
          setConfirmationPageConfig(normalizeConfirmationPageSettings(synced.confirmationPage));
        }
      })
      .catch(() => {});

    const handleSupportUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.confirmationPage) {
        setConfirmationPageConfig(normalizeConfirmationPageSettings(detail.confirmationPage));
      } else {
        setConfirmationPageConfig(
          normalizeConfirmationPageSettings(getPlatformSupportSettings().confirmationPage)
        );
      }
    };

    const handleOpenConfirmationPage = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      const payment: CompletedPaymentRecord | undefined = detail?.payment;
      if (!payment || payment.verifiedByPayPal !== true) return;
      const snap = loadPrePaymentStateSnapshot();
      const originPath = sanitizeInternalReturnPath(
        snap?.originPath || payment.returnPath || getCurrentSafeInternalPath()
      );
      preConfirmationOriginPathRef.current = originPath;
      setConfirmationRouteStatus(null);
      setGlobalVerifiedReturnState({
        payment: { ...payment, returnPath: originPath },
        snapshot: snap,
        onAfterReturn: typeof detail?.onAfterReturn === 'function' ? detail.onAfterReturn : undefined,
        extraNote: typeof detail?.extraNote === 'string' ? detail.extraNote : undefined,
      });
      if (typeof window !== 'undefined' && !isPaymentConfirmationPath(window.location.pathname)) {
        try {
          window.history.replaceState(window.history.state, '', PAYMENT_CONFIRMATION_ROUTE_PATH);
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('platform-support-settings-updated', handleSupportUpdated);
    window.addEventListener(SYOMAX_OPEN_CONFIRMATION_PAGE_EVENT, handleOpenConfirmationPage);
    return () => {
      window.removeEventListener('platform-support-settings-updated', handleSupportUpdated);
      window.removeEventListener(SYOMAX_OPEN_CONFIRMATION_PAGE_EVENT, handleOpenConfirmationPage);
    };
  }, []);

  useEffect(() => {
    saveCurrentAppNavContext({
      activeTenantId,
      activePublicPage,
      isDonationsPageOpenInPortal,
      returnToDonations,
      activeTab,
      isMasterAdminOpen,
    });
  }, [
    activeTenantId,
    activePublicPage,
    isDonationsPageOpenInPortal,
    returnToDonations,
    activeTab,
    isMasterAdminOpen,
  ]);

  const restoreOriginViewFromSnapshot = (
    snapshot: PrePaymentStateSnapshot | null,
    overrideReturnPath?: string,
    scrollAfter = true
  ) => {
    if (!snapshot && !overrideReturnPath) return;

    const targetTenantId = snapshot?.activeTenantId || null;
    if (targetTenantId && targetTenantId === 'portal') {
      setActiveTenantId('portal');
      setActiveTenantIdState('portal');
      if (snapshot?.activePublicPage) {
        setActivePublicPage(snapshot.activePublicPage as PublicPageKey);
      }
      setIsDonationsPageOpenInPortal(Boolean(snapshot?.isDonationsPageOpenInPortal));
      if (snapshot?.isMasterAdminOpen && getMasterAdminSession()) {
        setIsMasterAdminOpen(true);
      }
    } else if (targetTenantId && targetTenantId !== 'portal') {
      if (activeTenantId !== targetTenantId) {
        const openAdmin = snapshot?.activeTab === 'admin';
        switchTenant(targetTenantId, Boolean(snapshot?.returnToDonations), undefined, false);
        if (openAdmin) {
          const validAdmin = isValidAdminSessionForTenant(
            getStoredCurrentAdminSession(targetTenantId),
            'admin',
            targetTenantId,
            getStoredSubAdmins(targetTenantId)
          );
          if (validAdmin) {
            setRole('admin');
            setActiveTab('admin');
          }
        } else if (snapshot?.activeTab) {
          setActiveTab(snapshot.activeTab);
        }
      } else if (snapshot?.activeTab) {
        if (snapshot.activeTab === 'admin') {
          const validAdmin = isValidAdminSessionForTenant(
            currentAdminSession,
            'admin',
            targetTenantId,
            subAdmins
          );
          if (validAdmin) setActiveTab('admin');
        } else {
          setActiveTab(snapshot.activeTab);
        }
      }

      if (snapshot?.activeAdminTab) {
        window.setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent(SYOMAX_RESTORE_ADMIN_TAB_EVENT, {
              detail: {
                adminTab: snapshot.activeAdminTab,
                tenantId: targetTenantId,
              },
            })
          );
        }, 60);
      }
    }

    const safeOrigin = sanitizeInternalReturnPath(snapshot?.originPath || overrideReturnPath || '/');
    if (typeof window !== 'undefined') {
      try {
        const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (safeOrigin && currentFull !== safeOrigin && !safeOrigin.includes('syomax_paypal_')) {
          window.history.replaceState(window.history.state, '', safeOrigin);
        }
      } catch {}
    }

    if (scrollAfter && typeof window !== 'undefined') {
      const targetY = snapshot?.scrollY ?? 0;
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          window.scrollTo({ top: targetY, behavior: 'auto' });
        }, 80);
      });
    }
  };

  useEffect(() => {
    if (processedPaymentReturnRef.current || typeof window === 'undefined') return;

    let params: URLSearchParams;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }

    const isConfPath = isPaymentConfirmationPath(window.location.pathname);
    const isPayPalReturn = params.get('syomax_paypal_return') === '1';
    const isPayPalCancel = params.get('syomax_paypal_cancel') === '1';
    const tokenOrderId = String(params.get('token') || params.get('orderId') || '').trim();
    const txParam = String(params.get('tx') || '').trim();
    const serverOrderToken = String(params.get('srv_tok') || '').trim();

    if (!isPayPalReturn && !isPayPalCancel && !isConfPath) return;

    processedPaymentReturnRef.current = true;
    stripPaymentReturnParamsFromUrl();

    const snapshot = loadPrePaymentStateSnapshot();

    if (isPayPalCancel) {
      setConfirmationRouteStatus(null);
      restoreOriginViewFromSnapshot(snapshot, undefined, true);
      clearPrePaymentStateSnapshot();
      addToast(
        'info',
        'تم إلغاء عملية الدفع قبل تأكيدها. تمت إعادتك إلى نفس صفحتك السابقة مع الحفاظ على جميع بياناتك دون خصم أي مبلغ.'
      );
      return;
    }

    // Security requirement: merely opening /payment-confirmation without a verified payment ID MUST NOT count as payment proof!
    if (!tokenOrderId && !txParam) {
      if (isConfPath) {
        setConfirmationRouteStatus({ mode: 'unverified' });
      } else {
        restoreOriginViewFromSnapshot(snapshot, undefined, true);
        addToast('error', 'تعذر العثور على رقم طلب الدفع عند العودة من البوابة.');
      }
      return;
    }

    if (isConfPath) {
      setConfirmationRouteStatus({ mode: 'verifying' });
    }

    const applyVerifiedReturnPayload = (completed: CompletedPaymentRecord) => {
      if (completed.purpose === 'platform_support' && completed.record) {
        try {
          const existing = getAllPlatformSupportDonations();
          saveAllPlatformSupportDonations([
            completed.record,
            ...existing.filter((d) => d.id !== completed.record.id),
          ]);
        } catch {}
      }
      if (completed.tenant?.id) {
        try {
          const allTenants = getAllTenants();
          const idx = allTenants.findIndex((t) => t.id === completed.tenant.id);
          if (idx !== -1) {
            allTenants[idx] = { ...allTenants[idx], ...completed.tenant };
            saveAllTenants(allTenants);
          }
        } catch {}
      }
      if (completed.adRequest?.id) {
        try {
          createOrUpdateAdCampaignRequest(completed.adRequest);
          if (completed.adRequest.tenantId) {
            clearCreateAdDraft(completed.adRequest.tenantId);
          }
        } catch {}
      }
      if (completed.setupRequest?.id) {
        try {
          upsertConfirmedSetupServiceRequestLocal(completed.setupRequest);
        } catch {}
      }

      syncTenantsFromBackend(true)
        .then(() => setTenantsVersion((v) => v + 1))
        .catch(() => {});
      syncPaymentsFromBackend(true).catch(() => {});
      fetchAdCampaignRequestsFromServer().catch(() => {});
      fetchSetupServiceRequestsFromServer().catch(() => {});

      window.dispatchEvent(
        new CustomEvent(SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT, { detail: completed })
      );

      setConfirmationRouteStatus(null);
      setGlobalVerifiedReturnState({
        payment: completed,
        snapshot,
      });
    };

    const lockKey = tokenOrderId || txParam;
    if (!acquireOrderProcessingLock(lockKey)) {
      return;
    }

    (async () => {
      try {
        const targetTenantForAuth = snapshot?.tenantId || snapshot?.activeTenantId || undefined;
        const cleanTenantAuth =
          targetTenantForAuth && targetTenantForAuth !== 'portal'
            ? targetTenantForAuth
            : undefined;
        const authToken = getEffectiveAuthTokenForTenant(cleanTenantAuth);
        const fbHeaders = await getFirebaseIdTokenHeader().catch(
          () => ({} as Record<string, string>)
        );
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...fbHeaders,
          ...(cleanTenantAuth ? { 'x-tenant-id': cleanTenantAuth } : {}),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        };

        const res = await fetch('/api/paypal/verify-return', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({
            orderId: tokenOrderId || undefined,
            transactionId: txParam || undefined,
            serverOrderToken: serverOrderToken || snapshot?.serverOrderToken || undefined,
            tenantId: cleanTenantAuth,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.verifiedByPayPal === true) {
          const recObj = data.record || data.adRequest || data.setupRequest || {};
          const commObj = data.commission || {};
          const origAmt =
            Number(commObj.originalAmount ?? recObj.originalAmount ?? recObj.amount ?? 0) ||
            undefined;
          const grossAmt =
            Number(
              commObj.grossAmount ??
                recObj.grossAmount ??
                recObj.amount ??
                data.record?.paidAmount ??
                origAmt ??
                0
            ) || undefined;
          const resolvedReturn = sanitizeInternalReturnPath(
            data.returnPath || snapshot?.originPath || '/'
          );
          preConfirmationOriginPathRef.current = resolvedReturn;
          const completed: CompletedPaymentRecord = {
            orderId: String(data.orderId || tokenOrderId || data.transactionId || txParam),
            transactionId: String(data.transactionId || txParam || data.orderId || tokenOrderId),
            serverOrderToken: serverOrderToken || snapshot?.serverOrderToken,
            purpose: String(data.purpose || snapshot?.purpose || 'platform_support'),
            paymentMethod: String(
              snapshot?.paymentMethod ||
                (String(data.record?.paymentMethod || '').includes('بطاقة')
                  ? 'card'
                  : 'paypal')
            ),
            originalAmount: origAmt,
            grossAmount: grossAmt,
            amount: grossAmt,
            currency: String(
              commObj.currency || recObj.currency || data.record?.paidCurrency || 'MAD'
            ),
            commissionRate: Number(commObj.commissionRate ?? recObj.commissionRate ?? 0),
            commissionAmount: Number(commObj.commissionAmount ?? recObj.commissionAmount ?? 0),
            netAmount: Number(commObj.netAmount ?? recObj.netAmount ?? origAmt ?? 0),
            paidOriginalAmount:
              Number(commObj.paidOriginalAmount ?? recObj.paidOriginalAmount ?? 0) || undefined,
            paidGrossAmount:
              Number(commObj.paidGrossAmount ?? recObj.paidGrossAmount ?? recObj.paidAmount ?? 0) ||
              undefined,
            paidCommissionAmount:
              Number(commObj.paidCommissionAmount ?? recObj.paidCommissionAmount ?? 0) ||
              undefined,
            paidNetAmount:
              Number(commObj.paidNetAmount ?? recObj.paidNetAmount ?? 0) || undefined,
            paidCurrency:
              String(commObj.paidCurrency || recObj.paidCurrency || '') || undefined,
            verifiedByPayPal: true,
            message:
              data.message ||
              'تمت عملية الدفع بنجاح وتم التحقق من الدفع وتأكيده من الخادم.',
            returnPath: resolvedReturn,
            completedAt: Date.now(),
            record: data.record,
            tenant: data.tenant,
            adRequest: data.adRequest,
            setupRequest: data.setupRequest,
          };
          markOrderCompletedClient(completed);
          applyVerifiedReturnPayload(completed);
        } else {
          if (isConfPath) {
            setConfirmationRouteStatus({
              mode: 'unverified',
              errorMessage:
                data?.message ||
                'لم يتم التحقق من إتمام هذه المعاملة لدى PayPal وخادم المنصة. لا يمكن عرض صفحة تأكيد الدفع.',
            });
          } else {
            restoreOriginViewFromSnapshot(snapshot, undefined, true);
            addToast(
              'error',
              data?.message ||
                'تعذر التحقق من إتمام عملية الدفع من البوابة. لم يتم احتساب أي عملية مدفوعة.'
            );
          }
        }
      } catch {
        if (isConfPath) {
          setConfirmationRouteStatus({
            mode: 'unverified',
            errorMessage:
              'تعذر الاتصال بخادم المنصة للتحقق من حالة الدفع لدى PayPal. لا يمكن عرض صفحة النجاح بدون تحقق.',
          });
        } else {
          restoreOriginViewFromSnapshot(snapshot, undefined, true);
          addToast(
            'error',
            'تعذر الاتصال بالخادم للتحقق من حالة الدفع. يرجى المحاولة مجدداً.'
          );
        }
      } finally {
        releaseOrderProcessingLock(lockKey);
      }
    })();
  }, []);

  const handleCompleteGlobalVerifiedReturn = () => {
    if (!globalVerifiedReturnState) return;
    const { payment, snapshot, onAfterReturn } = globalVerifiedReturnState;
    const targetReturn = sanitizeInternalReturnPath(
      preConfirmationOriginPathRef.current || snapshot?.originPath || payment.returnPath || '/'
    );
    preConfirmationOriginPathRef.current = null;
    setGlobalVerifiedReturnState(null);
    setConfirmationRouteStatus(null);
    if (onAfterReturn) {
      onAfterReturn();
    }
    if (snapshot) {
      restoreOriginViewFromSnapshot(snapshot, targetReturn, true);
    } else if (typeof window !== 'undefined' && isPaymentConfirmationPath(window.location.pathname)) {
      try {
        window.history.replaceState(window.history.state, '', targetReturn);
      } catch {
        // ignore
      }
    }
    clearPrePaymentStateSnapshot();
    setTenantsVersion((v) => v + 1);
  };

  const handleReturnFromUnverifiedConfirmationRoute = () => {
    const snap = loadPrePaymentStateSnapshot();
    setConfirmationRouteStatus(null);
    if (snap) {
      restoreOriginViewFromSnapshot(snap, snap.originPath || '/', true);
    } else if (typeof window !== 'undefined') {
      try {
        window.history.replaceState(window.history.state, '', '/');
      } catch {
        // ignore
      }
    }
  };

  const globalVerifiedPaymentOverlay = confirmationRouteStatus ? (
    <PaymentConfirmationPage
      mode={confirmationRouteStatus.mode}
      config={confirmationPageConfig}
      errorMessage={confirmationRouteStatus.errorMessage}
      fullScreen={true}
      onReturn={handleReturnFromUnverifiedConfirmationRoute}
    />
  ) : globalVerifiedReturnState && globalVerifiedReturnState.payment.verifiedByPayPal ? (
    confirmationPageConfig.enabled !== false ? (
      <PaymentConfirmationPage
        mode="verified"
        config={confirmationPageConfig}
        payment={globalVerifiedReturnState.payment}
        extraNote={globalVerifiedReturnState.extraNote}
        fullScreen={true}
        onReturn={handleCompleteGlobalVerifiedReturn}
      />
    ) : (
      <PaymentVerifiedConfirmationBanner
        fullScreenOverlay={true}
        title={tr('تمت عملية الدفع بنجاح وتم التحقق من الدفع وتأكيده')}
        message={globalVerifiedReturnState.payment.message}
        paymentMethodType={globalVerifiedReturnState.payment.paymentMethod}
        paymentMethodLabel={
          globalVerifiedReturnState.payment.paymentMethod === 'card' ||
          globalVerifiedReturnState.payment.paymentMethod === 'credit_card'
            ? tr('البطاقة البنكية (مؤكدة عبر الخادم)')
            : 'PayPal'
        }
        originalAmount={
          globalVerifiedReturnState.payment.originalAmount ??
          globalVerifiedReturnState.payment.netAmount
        }
        amount={
          globalVerifiedReturnState.payment.grossAmount ??
          globalVerifiedReturnState.payment.amount
        }
        currency={globalVerifiedReturnState.payment.currency}
        commissionRate={globalVerifiedReturnState.payment.commissionRate}
        commissionAmount={globalVerifiedReturnState.payment.commissionAmount}
        netAmount={globalVerifiedReturnState.payment.netAmount}
        paidOriginalAmount={globalVerifiedReturnState.payment.paidOriginalAmount}
        paidGrossAmount={globalVerifiedReturnState.payment.paidGrossAmount}
        paidCommissionAmount={globalVerifiedReturnState.payment.paidCommissionAmount}
        paidNetAmount={globalVerifiedReturnState.payment.paidNetAmount}
        paidCurrency={globalVerifiedReturnState.payment.paidCurrency}
        transactionId={globalVerifiedReturnState.payment.transactionId}
        orderId={globalVerifiedReturnState.payment.orderId}
        purposeLabel={getPaymentPurposeArabicLabel(globalVerifiedReturnState.payment.purpose)}
        extraNote={globalVerifiedReturnState.extraNote}
        redirectLabel={tr('العودة الآن إلى صفحتك السابقة')}
        countdownSeconds={3}
        autoRedirect={true}
        onCompleteRedirect={handleCompleteGlobalVerifiedReturn}
      />
    )
  ) : null;

  const handleOpenMediaModal = (media: {
    title: string;
    url: string;
    type: 'image' | 'video' | 'document';
    description?: string;
  }) => {
    if (media.type === 'document' || media.title.includes('إثبات') || media.title.includes('فاتورة')) {
      const allowed = isProofPreviewVisibleForUser({
        isAdmin: role === 'admin',
        isMember: !!loggedInMember,
        uiElements,
      });
      if (!allowed) {
        addToast('error', 'عذراً، معاينة وثيقة وفاتورة الإثبات محجوبة ومتاحة حصرياً للمنخرطين المسجلين في الجمعية');
        return;
      }
    }
    setMediaModalData(media);
  };

  // Document direction & font syncing is handled centrally by LanguageProvider
  const highlightedCampaignObj = useMemo(
    () =>
      highlightedCampaignId
        ? campaigns.find((c) => c.id === highlightedCampaignId) || null
        : null,
    [highlightedCampaignId, campaigns]
  );

  useSeoManager({
    activeTenantId,
    activePublicPage,
    activeTab,
    role,
    isMasterAdminOpen,
    isMasterAdminAuthModalOpen,
    isAssociationLoginOpen,
    isCreateWizardOpen,
    isMemberAuthOpen,
    isMemberRegistrationOpen,
    isAdminAuthOpen,
    hasLoggedInMember: Boolean(loggedInMember),
    lang,
    currentTenant,
    settings,
    highlightedCampaign: highlightedCampaignObj,
  });

  // Recalculate Unified Financials (Single Source of Truth for ManageContributions & ExpensesLedger)
  const unifiedFinancials = useMemo(
    () =>
      calculateUnifiedAssociationFinancials({
        operations,
        contributions,
        campaignContributions,
        contributionTypes,
        campaigns,
        tenantId: activeTenantId,
      }),
    [operations, contributions, campaignContributions, contributionTypes, campaigns, activeTenantId]
  );
  const { totalIncomes, totalExpenses, currentBalance, processedOperations } = unifiedFinancials;

  // ---------------- OPERATIONS HANDLERS ----------------
  const handleSaveOperation = async (
    opData: Partial<FinancialOperation>,
    editId?: string
  ) => {
    const cleanTenant = !activeTenantId || activeTenantId === 'portal' ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const deletedOpSet = new Set(getDeletedOperationIds(cleanTenant));
    const deletedContribSet = new Set(getDeletedContributionIds(cleanTenant));

    // Helper: combine latest ref + localStorage so a stale React closure can NEVER drop previous operations
    const getAuthoritativeBaseOperations = (): FinancialOperation[] => {
      const map = new Map<string, FinancialOperation>();
      for (const stored of getStoredOperations(cleanTenant)) {
        if (!stored || !stored.id || deletedOpSet.has(stored.id)) continue;
        if (stored.isUnpaidContributionDeduction || String(stored.id).startsWith('op-unpaid-deduction-')) continue;
        map.set(stored.id, stored);
      }
      for (const live of operationsRef.current || []) {
        if (!live || !live.id || deletedOpSet.has(live.id)) continue;
        if (live.isUnpaidContributionDeduction || String(live.id).startsWith('op-unpaid-deduction-')) continue;
        const prev = map.get(live.id);
        map.set(live.id, prev ? { ...prev, ...live } : live);
      }
      return Array.from(map.values());
    };

    const getAuthoritativeBaseContributions = (): MemberContribution[] => {
      const map = new Map<string, MemberContribution>();
      for (const stored of getStoredContributions(cleanTenant)) {
        if (!stored || !stored.id || deletedContribSet.has(stored.id)) continue;
        map.set(stored.id, stored);
      }
      for (const live of contributionsRef.current || []) {
        if (!live || !live.id || deletedContribSet.has(live.id)) continue;
        const prev = map.get(live.id);
        map.set(live.id, prev ? { ...prev, ...live } : live);
      }
      return Array.from(map.values());
    };

    recordLocalMutationTimestamp(`tenant:${cleanTenant}:operations`);
    recordLocalMutationTimestamp(`tenant:${cleanTenant}:contributions`);

    if (editId) {
      // 1. In-place Edit: Preserve original ID & Code, Append Revision
      const baseOperations = getAuthoritativeBaseOperations();
      const baseContributions = getAuthoritativeBaseContributions();
      const existingOp = baseOperations.find((o) => o.id === editId);
      if (!existingOp) {
        addToast('error', 'العملية المالية المطلوبة غير موجودة.');
        return { success: false, error: 'Operation not found' };
      }

      const res = await apiUpdateOperationInPlace(
        editId,
        { ...opData, tenantId: cleanTenant, associationId: cleanTenant },
        existingOp,
        currentAdminSession,
        subAdmins
      );

      if (!res.success || !res.data) {
        addToast('error', res.error || 'تم رفض التعديل أمنياً: لا تملك صلاحية تعديل العمليات المالية.');
        return res;
      }

      const { updatedOperation, changeSummary } = res.data;
      const nowIso = new Date().toISOString();
      const taggedUpdatedOp: FinancialOperation = {
        ...updatedOperation,
        tenantId: cleanTenant,
        associationId: cleanTenant,
        updatedAt: nowIso,
      };

      // Update strictly in-place without dropping any other operations
      const updatedList = baseOperations.map((op) => (op.id === editId ? taggedUpdatedOp : op));

      // Also sync any linked MemberContribution in «سجل المساهمات والانخراطات»
      const removedContribIdsOnEdit: string[] = [];
      let updatedContribs = baseContributions.filter((c) => {
        const isLinked = c.financialOperationId === editId || c.id === `contrib-op-${editId}`;
        if (isLinked && taggedUpdatedOp.type === 'expense') {
          removedContribIdsOnEdit.push(c.id);
          recordDeletedContributionId(c.id, cleanTenant);
          return false;
        }
        return true;
      }).map((c) => {
        if (c.financialOperationId === editId || c.id === `contrib-op-${editId}`) {
          return {
            ...c,
            amount: Number(taggedUpdatedOp.amount) || c.amount,
            date: taggedUpdatedOp.date || c.date,
            paymentMethod: (taggedUpdatedOp.paymentMethod as any) || c.paymentMethod,
            notes: taggedUpdatedOp.description
              ? `${taggedUpdatedOp.title} - ${taggedUpdatedOp.description}`
              : taggedUpdatedOp.title || c.notes,
            tenantId: cleanTenant,
            associationId: cleanTenant,
          };
        }
        return c;
      });

      // Keep linked CampaignContribution synced when editing an `op-camp-*` operation
      if (editId.startsWith('op-camp-')) {
        const linkedCcId = editId.replace('op-camp-', '');
        if (campaignContributions.some((cc) => cc.id === linkedCcId)) {
          const updatedCc = campaignContributions.map((cc) =>
            cc.id === linkedCcId
              ? {
                  ...cc,
                  amount: Number(taggedUpdatedOp.amount) || cc.amount,
                  date: taggedUpdatedOp.date || cc.date,
                  updatedAt: nowIso,
                  _updatedAt: nowIso,
                }
              : cc
          );
          setCampaignContributions(updatedCc);
          saveCampaignContributions(updatedCc, cleanTenant);
          const recalcCampaigns = recalculateCampaignsFromContributions(campaigns, updatedCc);
          setCampaigns(recalcCampaigns);
          saveCampaigns(recalcCampaigns, cleanTenant);
          campaignsApi.saveContributions(updatedCc, cleanTenant).catch(() => {});
          campaignsApi.saveCampaigns(recalcCampaigns, cleanTenant).catch(() => {});
        }
      }

      const reconciled = reconcileUnpaidContributionDeductions(
        updatedContribs,
        updatedList,
        cleanTenant
      );

      operationsRef.current = reconciled.reconciledOperations;
      contributionsRef.current = reconciled.reconciledContributions;
      setContributions(reconciled.reconciledContributions);
      setOperations(reconciled.reconciledOperations);

      const savedOk = await saveContributionsAndOperations(
        reconciled.reconciledContributions,
        reconciled.reconciledOperations,
        cleanTenant,
        reconciled.removedOperationIds,
        removedContribIdsOnEdit
      );
      if (!savedOk) {
        addToast('error', 'تعذر حفظ تعديلات العملية المالية في قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
        return { success: false, error: 'تعذر الحفظ في الخادم' };
      }

      // Sync linked activity expense when an expense operation is edited in the Financial Ledger
      if (taggedUpdatedOp.type === 'expense') {
        const nextAmount = Number(taggedUpdatedOp.amount) || 0;
        const syncIso = new Date().toISOString();
        let didSyncAct = false;
        const updatedActivitiesList = activities.map((act) => {
          if (act.financialOperationId === editId && (Number(act.spentAmount) || 0) !== nextAmount) {
            didSyncAct = true;
            return {
              ...act,
              spentAmount: nextAmount,
              spentAmountZeroExplicit: nextAmount === 0 ? true : false,
              updatedAt: syncIso,
            };
          }
          return act;
        });
        if (didSyncAct) {
          setActivities(updatedActivitiesList);
          saveActivities(updatedActivitiesList, true, cleanTenant);
          apiSyncActivities(updatedActivitiesList, currentAdminSession, cleanTenant).catch(() => {});
        }
      }

      // Audit log
      const performerName = currentAdminSession?.fullName || settings.name || 'إدارة الجمعية';
      const logDesc = `تعديل في نفس السجل للعملية (${existingOp.code}): ${changeSummary.join(' | ')}`;
      const updatedLogs = addAuditLog(
        'update',
        'operation',
        logDesc,
        performerName,
        currentAdminSession?.type,
        currentAdminSession?.phone,
        cleanTenant
      );
      setAuditLogs(updatedLogs);

      addToast('success', 'تم حفظ التعديلات في نفس السجل المالي الأصلي وإعادة احتساب الرصيد بنجاح!');
      return { success: true, operation: taggedUpdatedOp };
    } else {
      // 2. New Operation Creation — STRICT APPEND-ONLY RECORDING
      const res = await apiCreateOperation(
        {
          ...opData,
          tenantId: cleanTenant,
          associationId: cleanTenant,
        } as Omit<FinancialOperation, 'id' | 'balanceAfter' | 'createdAt'>,
        currentAdminSession,
        subAdmins
      );

      if (!res.success || !res.data) {
        addToast('error', res.error || 'تم رفض إضافة العملية أمنياً: لا تملك صلاحية إضافة عمليات مالية.');
        return res;
      }

      const nowIso = new Date().toISOString();
      const newOperation: FinancialOperation = {
        ...res.data,
        tenantId: cleanTenant,
        associationId: cleanTenant,
        updatedAt: (res.data as any).updatedAt || nowIso,
      };

      // Merge authoritative server list + latest client ref + stored operations + newly created op by ID
      const mergedOpsById = new Map<string, FinancialOperation>();
      for (const existing of getAuthoritativeBaseOperations()) {
        if (existing && existing.id && !deletedOpSet.has(existing.id)) {
          mergedOpsById.set(existing.id, existing);
        }
      }
      if (Array.isArray(res.operations)) {
        for (const srvOp of res.operations) {
          if (!srvOp || !srvOp.id || deletedOpSet.has(srvOp.id)) continue;
          if (srvOp.isUnpaidContributionDeduction || String(srvOp.id).startsWith('op-unpaid-deduction-')) continue;
          const prev = mergedOpsById.get(srvOp.id);
          mergedOpsById.set(srvOp.id, prev ? { ...prev, ...srvOp } : srvOp);
        }
      }
      mergedOpsById.set(newOperation.id, newOperation);
      const updatedOps = Array.from(mergedOpsById.values());

      // Merge authoritative server contributions + latest client contributions
      const mergedContribsById = new Map<string, MemberContribution>();
      for (const existingC of getAuthoritativeBaseContributions()) {
        if (existingC && existingC.id && !deletedContribSet.has(existingC.id)) {
          mergedContribsById.set(existingC.id, existingC);
        }
      }
      if (Array.isArray(res.contributions)) {
        for (const srvC of res.contributions) {
          if (!srvC || !srvC.id || deletedContribSet.has(srvC.id)) continue;
          const prev = mergedContribsById.get(srvC.id);
          mergedContribsById.set(srvC.id, prev ? { ...prev, ...srvC } : srvC);
        }
      }

      // If this is an income operation, ensure its linked MemberContribution is also present
      let updatedContribs = Array.from(mergedContribsById.values());
      if (newOperation.type === 'income' && Number(newOperation.amount) > 0) {
        const linkedContribId = `contrib-op-${newOperation.id}`;
        const alreadyHasContrib = updatedContribs.some(
          (c) => c.id === linkedContribId || c.financialOperationId === newOperation.id
        );
        if (!alreadyHasContrib) {
          const opPaymentState = resolveActualPaymentState(newOperation as any);
          const isOpPaid = opPaymentState === 'completed';
          const isOpNegative = opPaymentState === 'unpaid' || opPaymentState === 'rejected';
          const newContrib: MemberContribution = {
            id: linkedContribId,
            memberId: newOperation.memberId || `donor-${newOperation.id}`,
            memberCode: newOperation.memberId ? newOperation.code || 'منخرط' : 'موارد ومساعدات',
            memberName: newOperation.memberName || newOperation.addedBy || newOperation.title || 'موارد ومساعدات مالية',
            amount: Number(newOperation.amount),
            date: newOperation.date || new Date().toISOString().slice(0, 10),
            time: new Date().toTimeString().slice(0, 8),
            createdAt: newOperation.createdAt || nowIso,
            updatedAt: nowIso,
            status: opPaymentState,
            isPaid: isOpPaid,
            paymentStatus: isOpPaid ? 'paid' : opPaymentState,
            isNegative: isOpNegative,
            amountSign: isOpNegative ? '-' : '+',
            category: newOperation.category === 'membership_fee' ? 'membership_fee' : 'donation',
            paymentMethod: (newOperation.paymentMethod as any) || 'bank_transfer',
            notes: newOperation.description
              ? `${newOperation.title} - ${newOperation.description}`
              : newOperation.title || 'موارد ومساعدات مالية للجمعية',
            financialOperationId: newOperation.id,
            contributionTypeName:
              newOperation.category === 'aid'
                ? 'مساهمة مالية في موارد ومساعدات مالية للجمعية'
                : newOperation.category === 'membership_fee'
                ? 'واجب الانخراط السنوي'
                : newOperation.title || 'مساهمة مالية للجمعية',
            tenantId: cleanTenant,
            associationId: cleanTenant,
          };
          updatedContribs = [newContrib, ...updatedContribs];
        }
      }

      const reconciled = reconcileUnpaidContributionDeductions(
        updatedContribs,
        updatedOps,
        cleanTenant
      );

      recordLocalMutationTimestamp(`tenant:${cleanTenant}:operations`);
      recordLocalMutationTimestamp(`tenant:${cleanTenant}:contributions`);

      operationsRef.current = reconciled.reconciledOperations;
      contributionsRef.current = reconciled.reconciledContributions;
      setContributions((prev) => {
        const map = new Map<string, MemberContribution>();
        for (const p of prev || []) {
          if (p && p.id && !deletedContribSet.has(p.id)) map.set(p.id, p);
        }
        for (const nextC of reconciled.reconciledContributions) {
          if (nextC && nextC.id && !deletedContribSet.has(nextC.id)) {
            const ex = map.get(nextC.id);
            map.set(nextC.id, ex ? { ...ex, ...nextC } : nextC);
          }
        }
        return Array.from(map.values());
      });
      setOperations((prev) => {
        const map = new Map<string, FinancialOperation>();
        for (const p of prev || []) {
          if (!p || !p.id || deletedOpSet.has(p.id)) continue;
          if (p.isUnpaidContributionDeduction || String(p.id).startsWith('op-unpaid-deduction-')) continue;
          map.set(p.id, p);
        }
        for (const nextOp of reconciled.reconciledOperations) {
          if (!nextOp || !nextOp.id || deletedOpSet.has(nextOp.id)) continue;
          if (nextOp.isUnpaidContributionDeduction || String(nextOp.id).startsWith('op-unpaid-deduction-')) continue;
          const ex = map.get(nextOp.id);
          map.set(nextOp.id, ex ? { ...ex, ...nextOp } : nextOp);
        }
        return calculateFinancials(Array.from(map.values())).processedOperations;
      });

      const savedOk = await saveContributionsAndOperations(
        reconciled.reconciledContributions,
        reconciled.reconciledOperations,
        cleanTenant,
        reconciled.removedOperationIds
      );
      if (!savedOk) {
        addToast('error', 'تعذر حفظ العملية المالية في قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
        return { success: false, error: 'تعذر الحفظ في الخادم' };
      }

      const logDesc =
        newOperation.type === 'income'
          ? `تسجيل مدخول/مساهمة مالية جديدة بقيمة +${newOperation.amount} ${assocCurrLabel} (${newOperation.title})`
          : `تسجيل مصروف عمل خيري بقيمة -${newOperation.amount} ${assocCurrLabel} (${newOperation.title})`;

      const updatedLogs = addAuditLog(
        'create',
        'operation',
        logDesc,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية',
        currentAdminSession?.type,
        currentAdminSession?.phone,
        cleanTenant
      );
      setAuditLogs(updatedLogs);

      const isConfirmedIncome =
        newOperation.type === 'income' && resolveActualPaymentState(newOperation as any) === 'completed';
      if (isConfirmedIncome) {
        try {
          confetti({
            particleCount: 80,
            spread: 70,
            origin: { y: 0.6 },
          });
        } catch (e) {}
      }

      addToast(
        'success',
        newOperation.type === 'income' && !isConfirmedIncome
          ? 'تم تسجيل العملية المالية بحالة قيد المراجعة/غير مدفوعة — لن تُضاف للرصيد إلا بعد تأكيد الدفع والتحصيل.'
          : 'تم تسجيل العملية المالية بنجاح وتحديث الرصيد المالي!'
      );
      return { success: true, operation: newOperation };
    }
  };

  const handleDeleteOperation = async (id: string) => {
    const cleanTenant = !activeTenantId || activeTenantId === 'portal' ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const currentContribsList = contributionsRef.current || contributions;
    const isProtectedContribOp =
      id.startsWith('op-fee-') ||
      id.startsWith('op-camp-') ||
      currentContribsList.some(
        (c) =>
          c.financialOperationId === id &&
          (c.category === 'membership_fee' ||
            c.id.startsWith('contrib-fee-') ||
            c.id.startsWith('contrib-don-'))
      );
    if (isProtectedContribOp) {
      addToast('error', 'تم منع حذف المساهمات والانخراطات نهائياً لأدمن الجمعية حفاظاً على سلامة السجل المالي.');
      return;
    }

    const res = await apiDeleteOperation(id, currentAdminSession, subAdmins);
    if (!res.success) {
      addToast('error', res.error || 'تم رفض حذف العملية أمنياً: لا تملك صلاحية حذف العمليات المالية.');
      return;
    }

    if (!window.confirm('هل أنت متأكد من حذف هذه العملية المالية؟ سيتم تحديث الرصيد وتسجيل العملية في سجل التدقيق.')) {
      return;
    }

    const currentOpsList = operationsRef.current || operations;
    const opToDelete = currentOpsList.find((op) => op.id === id);

    recordDeletedOperationId(id, cleanTenant);

    const updatedOps = currentOpsList.filter((op) => op.id !== id);

    const reconciled = reconcileUnpaidContributionDeductions(
      currentContribsList,
      updatedOps,
      cleanTenant
    );

    operationsRef.current = reconciled.reconciledOperations;
    contributionsRef.current = reconciled.reconciledContributions;
    setContributions(reconciled.reconciledContributions);
    setOperations(reconciled.reconciledOperations);

    const savedOk = await saveContributionsAndOperations(
      reconciled.reconciledContributions,
      reconciled.reconciledOperations,
      cleanTenant,
      [id, ...reconciled.removedOperationIds],
      []
    );
    if (!savedOk) {
      addToast('error', 'تعذر حذف العملية المالية من قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
      return;
    }

    const updatedLogs = addAuditLog(
      'delete',
      'operation',
      `حذف عملية مالية: ${opToDelete?.title || id} بقيمة ${opToDelete?.amount} ${assocCurrLabel}`,
      currentAdminSession?.fullName || settings.name || 'إدارة الجمعية',
      currentAdminSession?.type,
      currentAdminSession?.phone,
      cleanTenant
    );
    setAuditLogs(updatedLogs);
    addToast('info', 'تم حذف العملية وتحديث الرصيد المالي.');
  };

  // ---------------- MEMBERS HANDLERS ----------------
  const handleSaveMember = async (memberData: Omit<Member, 'id'>) => {
    const action = editingMember ? 'canEdit' : 'canAdd';
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'members', action);
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً.');
      return;
    }

    if (editingMember) {
      // Update
      const newFee = Number(memberData.annualFee) || 0;
      const feeDate = memberData.joinDate || editingMember.joinDate || new Date().toISOString().slice(0, 10);
      const feeOpId = `op-fee-${editingMember.id}`;
      const feeContribId = `contrib-fee-${editingMember.id}`;

      const chosenPaymentMethod = (memberData.membershipPaymentMethod as PaymentMethodType) || 'bank_transfer';
      const updated = members.map((m) =>
        m.id === editingMember.id ? { ...memberData, id: editingMember.id, annualFee: newFee, membershipPaymentMethod: chosenPaymentMethod } : m
      );

      let updatedOps = [...operations];
      let updatedContribs = [...contributions];

      const existingOpIndex = updatedOps.findIndex(
        (op) => op.id === feeOpId || (op.memberId === editingMember.id && op.category === 'membership_fee')
      );

      const existingContribIndex = updatedContribs.findIndex(
        (c) => c.id === feeContribId || (c.memberId === editingMember.id && c.category === 'membership_fee')
      );

      if (newFee > 0) {
        const linkedContribState: ContributionStatus =
          existingContribIndex >= 0
            ? resolveActualPaymentState(updatedContribs[existingContribIndex] as any)
            : existingOpIndex >= 0
            ? resolveActualPaymentState(updatedOps[existingOpIndex] as any)
            : 'pending';
        const isLinkedFeePaid = linkedContribState === 'completed';

        if (existingOpIndex >= 0) {
          const targetOp = updatedOps[existingOpIndex];
          updatedOps[existingOpIndex] = {
            ...targetOp,
            title: `واجب انخراط سنوي: ${memberData.fullName} (${memberData.memberCode})`,
            description: `استخلاص واجب الانخراط السنوي للمنخرط ${memberData.fullName} (${memberData.memberCode}) بتاريخ ${feeDate}`,
            amount: newFee,
            memberName: memberData.fullName,
            date: feeDate,
            paymentMethod: chosenPaymentMethod,
            updatedAt: new Date().toISOString(),
            updatedBy: currentAdminSession?.fullName || 'إدارة الجمعية',
          };
        } else {
          const newOp: FinancialOperation = {
            id: feeOpId,
            code: `REC-${new Date().getFullYear()}-${memberData.memberCode}`,
            title: `واجب انخراط سنوي: ${memberData.fullName} (${memberData.memberCode})`,
            description: `استخلاص واجب الانخراط السنوي للمنخرط ${memberData.fullName} (${memberData.memberCode}) بتاريخ ${feeDate}`,
            type: 'income',
            category: 'membership_fee',
            amount: newFee,
            date: feeDate,
            memberId: editingMember.id,
            memberName: memberData.fullName,
            paymentMethod: chosenPaymentMethod,
            status: linkedContribState,
            isPaid: isLinkedFeePaid,
            paymentStatus: isLinkedFeePaid ? 'paid' : linkedContribState,
            addedBy: currentAdminSession?.fullName || 'إدارة الجمعية',
            createdAt: new Date().toISOString(),
            proofUrls: (memberData as any).proofImageUrl ? [(memberData as any).proofImageUrl] : undefined,
          };
          updatedOps = [newOp, ...updatedOps];
        }

        const opId = existingOpIndex >= 0 ? updatedOps[existingOpIndex].id : feeOpId;

        if (existingContribIndex >= 0) {
          const targetContrib = updatedContribs[existingContribIndex];
          updatedContribs[existingContribIndex] = {
            ...targetContrib,
            amount: newFee,
            memberName: memberData.fullName,
            memberCode: memberData.memberCode,
            date: feeDate,
            paymentMethod: chosenPaymentMethod,
            financialOperationId: opId,
            proofImageUrl: (memberData as any).proofImageUrl || (memberData as any).receiptUrl || targetContrib.proofImageUrl,
            receiptUrl: (memberData as any).proofImageUrl || (memberData as any).receiptUrl || targetContrib.receiptUrl,
          };
        } else {
          const newContrib: MemberContribution = {
            id: feeContribId,
            memberId: editingMember.id,
            memberCode: memberData.memberCode,
            memberName: memberData.fullName,
            amount: newFee,
            date: feeDate,
            time: '12:00:00',
            createdAt: new Date().toISOString(),
            status: linkedContribState,
            isPaid: isLinkedFeePaid,
            paymentStatus: isLinkedFeePaid ? 'paid' : linkedContribState,
            isNegative: linkedContribState === 'unpaid' || linkedContribState === 'rejected',
            amountSign: linkedContribState === 'unpaid' || linkedContribState === 'rejected' ? '-' : '+',
            category: 'membership_fee',
            paymentMethod: chosenPaymentMethod,
            notes: isLinkedFeePaid
              ? `واجب الانخراط السنوي (${feeDate})`
              : `واجب الانخراط السنوي (${feeDate}) - قيد المراجعة والتحقق`,
            financialOperationId: opId,
            proofImageUrl: (memberData as any).proofImageUrl || (memberData as any).receiptUrl,
            receiptUrl: (memberData as any).proofImageUrl || (memberData as any).receiptUrl,
          };
          updatedContribs = [newContrib, ...updatedContribs];
        }
      } else {
        // If fee was set to 0, remove previous fee op & contribution so balance is not inflated
        if (existingOpIndex >= 0) {
          const removedOp = updatedOps[existingOpIndex];
          if (removedOp?.id) recordDeletedOperationId(removedOp.id, activeTenantId);
          updatedOps = updatedOps.filter((_, idx) => idx !== existingOpIndex);
        }
        if (existingContribIndex >= 0) {
          const removedC = updatedContribs[existingContribIndex];
          if (removedC?.id) recordDeletedContributionId(removedC.id, activeTenantId);
          updatedContribs = updatedContribs.filter((_, idx) => idx !== existingContribIndex);
        }
      }

      const reconciledEdit = reconcileUnpaidContributionDeductions(
        updatedContribs,
        updatedOps,
        activeTenantId
      );
      const [okMembers, okFin] = await Promise.all([
        saveMembers(updated),
        saveContributionsAndOperations(
          reconciledEdit.reconciledContributions,
          reconciledEdit.reconciledOperations,
          activeTenantId,
          reconciledEdit.removedOperationIds
        ),
      ]);

      if (!okMembers || !okFin) {
        addToast('error', 'تعذر حفظ تعديلات المنخرط في قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
        return;
      }

      setMembers(updated);
      setContributions(reconciledEdit.reconciledContributions);
      setOperations(reconciledEdit.reconciledOperations);
      setEditingMember(null);

      const updatedLogs = addAuditLog(
        'update',
        'member',
        `تعديل بيانات المنخرط: ${memberData.fullName} (${memberData.memberCode}) وتحديث السجل المالي (+${newFee} ${assocCurrLabel})`,
        currentAdminSession?.fullName || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);
      addToast('success', 'تم تعديل بيانات المنخرط ومزامنة السجل المالي وفق حالة الدفع الفعلية بنجاح!');
    } else {
      // Create
      const newFee = Number(memberData.annualFee) || 0;
      const chosenPaymentMethod = (memberData.membershipPaymentMethod as PaymentMethodType) || 'bank_transfer';
      const newMember: Member = {
        ...memberData,
        id: `m-${Date.now()}`,
        annualFee: newFee,
        membershipPaymentMethod: chosenPaymentMethod,
      };
      const updatedMembers = [newMember, ...members];

      let updatedOps = [...operations];
      let updatedContribs = [...contributions];

      if (newFee > 0) {
        const feeDate = newMember.joinDate || new Date().toISOString().slice(0, 10);
        const feeOpId = `op-fee-${newMember.id}`;
        const feeContribId = `contrib-fee-${newMember.id}`;

        const newOperation: FinancialOperation = {
          id: feeOpId,
          code: `REC-${new Date().getFullYear()}-${newMember.memberCode}`,
          title: `واجب انخراط سنوي: ${newMember.fullName} (${newMember.memberCode})`,
          description: `استخلاص واجب الانخراط السنوي للمنخرط ${newMember.fullName} (${newMember.memberCode}) بتاريخ التسجيل ${feeDate} (قيد المراجعة)`,
          type: 'income',
          category: 'membership_fee',
          amount: newFee,
          date: feeDate,
          memberId: newMember.id,
          memberName: newMember.fullName,
          paymentMethod: chosenPaymentMethod,
          status: 'pending',
          isPaid: false,
          paymentStatus: 'pending',
          addedBy: currentAdminSession?.fullName || 'إدارة الجمعية',
          createdAt: new Date().toISOString(),
          proofUrls: newMember.proofImageUrl ? [newMember.proofImageUrl] : (newMember.receiptUrl ? [newMember.receiptUrl] : undefined),
        };

        const newContrib: MemberContribution = {
          id: feeContribId,
          memberId: newMember.id,
          memberCode: newMember.memberCode,
          memberName: newMember.fullName,
          amount: newFee,
          date: feeDate,
          time: new Date().toTimeString().slice(0, 8),
          createdAt: new Date().toISOString(),
          status: 'pending',
          isPaid: false,
          paymentStatus: 'pending',
          category: 'membership_fee',
          paymentMethod: chosenPaymentMethod,
          notes: `واجب الانخراط السنوي عند التسجيل (${feeDate}) - قيد المراجعة`,
          financialOperationId: feeOpId,
          proofImageUrl: newMember.proofImageUrl || newMember.receiptUrl,
          receiptUrl: newMember.proofImageUrl || newMember.receiptUrl,
        };

        updatedOps = [newOperation, ...operations];
        updatedContribs = [newContrib, ...contributions];
      }

      const reconciledCreate = reconcileUnpaidContributionDeductions(
        updatedContribs,
        updatedOps,
        activeTenantId
      );
      const [okMembers, okFin] = await Promise.all([
        saveMembers(updatedMembers),
        saveContributionsAndOperations(
          reconciledCreate.reconciledContributions,
          reconciledCreate.reconciledOperations,
          activeTenantId,
          reconciledCreate.removedOperationIds
        ),
      ]);

      if (!okMembers || !okFin) {
        addToast('error', 'تعذر حفظ المنخرط الجديد في قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
        return;
      }

      setMembers(updatedMembers);
      setContributions(reconciledCreate.reconciledContributions);
      setOperations(reconciledCreate.reconciledOperations);

      const updatedLogs = addAuditLog(
        'create',
        'member',
        `تسجيل منخرط جديد: ${newMember.fullName} (${newMember.memberCode}) وتقييد واجب الانخراط السنوي بمبلغ +${newFee} ${assocCurrLabel} (قيد المراجعة حتى تأكيد الدفع)`,
        currentAdminSession?.fullName || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);

      if (newFee > 0) {
        try {
          confetti({
            particleCount: 60,
            spread: 60,
            origin: { y: 0.6 },
          });
        } catch (e) {}
      }

      addToast(
        'success',
        newFee > 0
          ? `تم تسجيل المنخرط الجديد وتقييد واجب الانخراط (${newFee.toLocaleString()} ${assocCurrLabel}) بحالة قيد المراجعة حتى تأكيد الدفع.`
          : 'تم تسجيل المنخرط الجديد بنجاح!'
      );
    }
  };

  const handleDeleteMember = async (id: string, skipConfirm = false) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canDelete');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية حذف المنخرطين.');
      return;
    }

    if (!skipConfirm && !window.confirm('هل أنت متأكد من حذف هذا المنخرط؟ سيتم إلغاء أثره المالي وحذف مساهمات انخراطه من السجل وتحديث الرصيد.')) return;
    const memberToDelete = members.find((m) => m.id === id);
    const updatedMembers = members.filter((m) => m.id !== id);

    // Preserve historical contributions & membership fees in «سجل المساهمات والانخراطات» (strictly non-deletable)
    const currentTenantId = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const okMembers = await saveMembers(updatedMembers, currentTenantId, true, [id]);

    if (!okMembers) {
      addToast('error', 'تعذر حذف المنخرط من قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
      return;
    }

    setMembers(updatedMembers);

    const updatedLogs = addAuditLog(
      'delete',
      'member',
      `حذف المنخرط نهائيًا وإلغاء أثره المالي: ${memberToDelete?.fullName || id} (${memberToDelete?.memberCode || ''})`,
      currentAdminSession?.fullName || 'إدارة الجمعية'
    );
    setAuditLogs(updatedLogs);
    addToast('info', `تم حذف المنخرط «${memberToDelete?.fullName || ''}» وتحديث الرصيد المالي.`);
  };

  const handleToggleMemberStatus = async (id: string, targetStatus?: MemberStatus) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية تعديل حالة المنخرطين.');
      return;
    }

    const member = members.find((m) => m.id === id);
    if (!member) return;
    const currentActive = member.status === 'active';
    const newStatus: MemberStatus = targetStatus || (currentActive ? 'inactive' : 'active');
    if (member.status === newStatus) {
      return;
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const updated = members.map((m) =>
      m.id === id ? { ...m, status: newStatus } : m
    );

    // Update UI state immediately so it reflects right away on the association interface and member list
    setMembers(updated);

    const savedOk = await saveMembers(updated, currentTenant, true);
    if (!savedOk) {
      addToast('error', 'تعذر حفظ حالة المنخرط في قاعدة البيانات الدائمة. يرجى إعادة المحاولة.');
      return;
    }

    const updatedLogs = addAuditLog(
      'update',
      'member',
      `${newStatus === 'active' ? 'تفعيل حساب المنخرط' : 'إلغاء تفعيل حساب المنخرط (تعطيل مؤقت)'}: ${member.fullName} (${member.memberCode})`,
      currentAdminSession?.fullName || settings.name || 'إدارة الجمعية',
      currentAdminSession?.type,
      currentAdminSession?.phone,
      currentTenant
    );
    setAuditLogs(updatedLogs);

    if (newStatus === 'active') {
      addToast('success', `تم تفعيل حساب المنخرط «${member.fullName}» بنجاح! (نشط ومفعّل) 🟢`);
    } else {
      addToast('info', `تم إلغاء تفعيل حساب المنخرط «${member.fullName}» (غير نشط) مع الاحتفاظ بجميع بياناته وسجلاته 🔴`);
    }
  };

  // ---------------- ACTIVITIES HANDLERS ----------------
  const handleSaveActivity = async (activityData: Omit<ActivityItem, 'id'>): Promise<boolean> => {
    const action = editingActivity ? 'canEdit' : 'canAdd';
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', action);
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً.');
      return false;
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;

    if (editingActivity) {
      const preservedOpId = activityData.financialOperationId ?? editingActivity.financialOperationId;
      const nextSpentAmount = Number(activityData.spentAmount) || 0;
      const nowIso = new Date().toISOString();
      const updated = activities.map((act) =>
        act.id === editingActivity.id
          ? {
              ...act,
              ...activityData,
              id: editingActivity.id,
              financialOperationId: preservedOpId,
              spentAmountZeroExplicit: nextSpentAmount === 0 ? true : false,
              updatedAt: nowIso,
            }
          : act
      );

      // Persist permanently to backend database FIRST and verify
      const res = await apiSyncActivities(updated, currentAdminSession, currentTenant);
      if (!res || !res.success) {
        addToast('error', res?.error || 'تعذر حفظ تعديلات النشاط في قاعدة البيانات الدائمة.');
        return false;
      }

      const authoritativeList = Array.isArray(res.activities) ? res.activities : updated;
      setActivities(authoritativeList);
      saveActivities(authoritativeList, true, currentTenant);

      // Keep linked financial expense operation synchronized if its amount changed
      if (preservedOpId) {
        const linkedOp = operations.find((op) => op.id === preservedOpId);
        if (linkedOp && linkedOp.type === 'expense' && (Number(linkedOp.amount) || 0) !== nextSpentAmount) {
          const opEditPerm = checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canEdit');
          if (opEditPerm.allowed) {
            const opRes = await apiUpdateOperationInPlace(
              preservedOpId,
              { amount: nextSpentAmount, tenantId: currentTenant, associationId: currentTenant },
              linkedOp,
              currentAdminSession,
              subAdmins
            );
            if (opRes.success && opRes.data?.updatedOperation) {
              const taggedOp: FinancialOperation = {
                ...opRes.data.updatedOperation,
                tenantId: currentTenant,
                associationId: currentTenant,
              };
              const updatedOpsList = operations.map((op) => (op.id === preservedOpId ? taggedOp : op));
              const reconciledOps = reconcileUnpaidContributionDeductions(
                contributions,
                updatedOpsList,
                currentTenant
              );
              setOperations(reconciledOps.reconciledOperations);
              await saveContributionsAndOperations(
                reconciledOps.reconciledContributions,
                reconciledOps.reconciledOperations,
                currentTenant,
                reconciledOps.removedOperationIds
              ).catch(() => {});
            }
          }
        }
      }

      setEditingActivity(null);

      const updatedLogs = addAuditLog(
        'update',
        'activity',
        `تعديل بيانات النشاط الخيري: ${activityData.title}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);
      addToast('success', 'تم تحديث النشاط الخيري وحفظه في قاعدة البيانات بنجاح!');
      return true;
    } else {
      const newAct: ActivityItem = {
        ...activityData,
        id: `act-${Date.now()}`,
      };
      const updated = [newAct, ...activities];

      // Persist permanently to backend database FIRST and verify
      const res = await apiSyncActivities(updated, currentAdminSession, currentTenant);
      if (!res || !res.success) {
        addToast('error', res?.error || 'تعذر حفظ النشاط الجديد في قاعدة البيانات الدائمة.');
        return false;
      }

      const authoritativeList = Array.isArray(res.activities) ? res.activities : updated;
      setActivities(authoritativeList);
      saveActivities(authoritativeList, true, currentTenant);

      const updatedLogs = addAuditLog(
        'create',
        'activity',
        `إضافة نشاط خيري جديد: ${newAct.title} بتكلفة ${newAct.spentAmount} ${assocCurrLabel}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);
      addToast('success', 'تم حفظ ونشر النشاط الخيري في قاعدة البيانات بنجاح!');
      return true;
    }
  };

  const handleDeleteActivity = async (id: string): Promise<boolean> => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canDelete');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية حذف الأنشطة.');
      return false;
    }

    const prevActivities = activitiesRef.current;
    const actToDelete = prevActivities.find((a) => a.id === id);
    if (!actToDelete) {
      addToast('error', 'تعذر العثور على النشاط المطلوب حذفه.');
      return false;
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;

    // 1. Optimistic UI removal immediately upon confirmation
    recordDeletedActivityId(id, currentTenant);
    recordLocalMutationTimestamp(`tenant:${currentTenant}:activities`, Date.now());
    const optimisticActivities = prevActivities.filter((a) => a.id !== id);
    activitiesRef.current = optimisticActivities;
    setActivities(optimisticActivities);
    saveActivities(optimisticActivities, false, currentTenant);

    try {
      // 2. Authoritative Immediate Backend + Firestore Deletion
      const result = await apiDeleteActivity(id, currentAdminSession, currentTenant);

      if (!result.success) {
        // 3a. Rollback UI & local cache cleanly on failure
        unrecordDeletedActivityId(id, currentTenant);
        activitiesRef.current = prevActivities;
        setActivities(prevActivities);
        saveActivities(prevActivities, false, currentTenant);
        addToast('error', result.error || 'فشلت عملية حذف النشاط من قاعدة البيانات.');
        return false;
      }

      // 3b. Reconcile with authoritative server response (no redundant client Firestore full-sync)
      const deletedSet = new Set(getDeletedActivityIds(currentTenant));
      const updated = (Array.isArray(result.activities) ? result.activities : optimisticActivities).filter(
        (a) => a && a.id && a.id !== id && !deletedSet.has(a.id)
      );
      activitiesRef.current = updated;
      setActivities(updated);
      saveActivities(updated, false, currentTenant);

      // 4. Clean up uploaded video and thumbnails from Object Storage in background
      if (actToDelete?.videoMetadata?.id && actToDelete.videoMetadata.isUploadedDirectly) {
        deleteVideoFromObjectStorage(actToDelete.videoMetadata.id).catch((err) =>
          console.warn('Background cleanup of deleted activity video failed:', err)
        );
      }

      // 5. Reset featured activity if the deleted one was selected
      if (settings.featuredActivityId === id) {
        const updatedSettings = {
          ...settings,
          featuredActivityId: undefined,
        };
        saveSettings(updatedSettings, true, currentTenant);
        setSettings(updatedSettings);
        localStorage.removeItem('achayef_featured_manually_selected');
      }

      // 6. Audit Log
      const updatedLogs = addAuditLog(
        'delete',
        'activity',
        `حذف نشاط خيري نهائيًا: ${actToDelete.title || id}`,
        currentAdminSession?.fullName || (currentTenant === 'tenant_nour' ? 'جمعية النور للتنمية والتضامن' : 'إدارة الجمعية')
      );
      setAuditLogs(updatedLogs);

      // 7. Display Success Toast ONLY after confirmed server + Firestore deletion
      addToast('success', result.message || `تم حذف النشاط «${actToDelete.title}» بنجاح من قاعدة البيانات.`);
      return true;
    } catch (err: any) {
      console.error('[App] Failed to delete activity:', err);
      // Rollback UI & local cache cleanly on network/unexpected error
      unrecordDeletedActivityId(id, currentTenant);
      activitiesRef.current = prevActivities;
      setActivities(prevActivities);
      saveActivities(prevActivities, false, currentTenant);
      addToast('error', 'تعذر الاتصال بالخادم لإتمام حذف النشاط.');
      return false;
    }
  };

  const handleToggleActivityStatus = async (id: string) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً.');
      return;
    }

    const act = activities.find((a) => a.id === id);
    if (!act) return;
    const currentActive = act.isActive !== false && (act as any).isActive !== 'false';
    const newStatus = !currentActive;
    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const nowIso = new Date().toISOString();

    const updated = activities.map((a) =>
      a.id === id ? ({ ...a, isActive: newStatus, updatedAt: nowIso } as ActivityItem) : a
    );

    // 1. Immediately update UI state & localStorage so public views reflect the change instantaneously
    setActivities(updated);
    saveActivities(updated, true, currentTenant);

    if (!newStatus && selectedActivityIdForView === id) {
      setSelectedActivityIdForView(null);
    }

    // 2. Persist permanently to backend JSON database and Cloud Firestore
    const res = await apiToggleActivityStatus(id, newStatus, currentAdminSession, currentTenant);
    if (!res || !res.success) {
      addToast('error', res?.error || 'تعذر تحديث حالة النشاط في الخادم.');
      return;
    }

    const authoritativeList = Array.isArray(res.activities) ? res.activities : updated;
    saveActivities(authoritativeList, true, currentTenant);
    setActivities(authoritativeList);

    // If deactivated activity was chosen as custom featured, reset to automatic display
    if (!newStatus && settings.featuredActivityId === id) {
      const updatedSettings = {
        ...settings,
        featuredActivityId: undefined,
      };
      saveSettings(updatedSettings, true, currentTenant);
      setSettings(updatedSettings);
      localStorage.removeItem('achayef_featured_manually_selected');
    }

    const updatedLogs = addAuditLog(
      'update',
      'activity',
      `${newStatus ? 'تفعيل ظهور النشاط للمستخدمين' : 'إلغاء تفعيل ظهور النشاط (إخفاء)'}: ${act.title}`,
      currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
    );
    setAuditLogs(updatedLogs);

    if (newStatus) {
      addToast('success', `تم تفعيل النشاط «${act.title}» وسيظهر الآن للمستخدمين والزوار!`);
    } else {
      addToast('info', `تم إلغاء تفعيل النشاط «${act.title}» وتم إخفاؤه عن المستخدمين.`);
    }
  };

  const handleAddActivityGalleryImages = async (activityId: string, newUrls: string[]) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: غير مصرح لك بإضافة أو تعديل صور الأنشطة.');
      throw new Error(permCheck.reason || 'غير مصرح لك بإضافة أو تعديل صور الأنشطة.');
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;

    try {
      const res = await apiAddGalleryPhotos(activityId, newUrls, currentAdminSession, currentTenant);
      const targetAct = activities.find((a) => a.id === activityId);
      const updated = activities.map((a) => {
        if (a.id !== activityId) return a;
        if (res.activity) return res.activity;
        const existing = Array.isArray(a.galleryImages) ? [...a.galleryImages] : [];
        const merged = [...existing];
        for (const u of newUrls) {
          if (!merged.includes(u)) merged.push(u);
        }
        return {
          ...a,
          coverImage: a.coverImage || merged[0] || '',
          galleryImages: merged,
        };
      });

      setActivities(updated);
      saveActivities(updated, true, currentTenant);

      if (editingActivity && editingActivity.id === activityId) {
        const updatedAct = updated.find((a) => a.id === activityId);
        if (updatedAct) {
          setEditingActivity(updatedAct);
        }
      }

      const updatedLogs = addAuditLog(
        'update',
        'activity',
        `إضافة ${newUrls.length} صور جديدة لمعرض التوثيق الميداني للنشاط الخيري: ${targetAct?.title || activityId}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);

      addToast('success', 'تم رفع وحفظ الصور الإضافية في معرض التوثيق الميداني وقاعدة البيانات بنجاح.');
      return true;
    } catch (err: any) {
      addToast('error', err.message || 'تعذر حفظ الصور الإضافية في المعرض.');
      throw err;
    }
  };

  const handleDeleteActivityGalleryImage = async (activityId: string, imageIndex: number, imageUrl?: string) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: غير مصرح لك بتعديل أو حذف صور الأنشطة.');
      throw new Error(permCheck.reason || 'غير مصرح لك بتعديل أو حذف صور الأنشطة.');
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;

    try {
      const res = await apiDeleteSingleGalleryPhoto(activityId, imageIndex, imageUrl, currentAdminSession, currentTenant);
      const targetAct = activities.find((a) => a.id === activityId);
      const updated = activities.map((a) =>
        a.id === activityId ? (res.activity || { ...a, galleryImages: res.galleryImages }) : a
      );
      setActivities(updated);
      saveActivities(updated, true, currentTenant);

      if (editingActivity && editingActivity.id === activityId) {
        setEditingActivity({
          ...editingActivity,
          galleryImages: res.galleryImages,
        });
      }

      const updatedLogs = addAuditLog(
        'delete',
        'activity',
        `حذف صورة من معرض التوثيق الميداني للنشاط الخيري: ${targetAct?.title || activityId}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);

      addToast('success', 'تم حذف الصورة المحددة بنجاح من المعرض وقاعدة البيانات.');
      return true;
    } catch (err: any) {
      addToast('error', err.message || 'تعذر حذف الصورة من المعرض.');
      throw err;
    }
  };

  const handleDeleteAllActivityGalleryImages = async (activityId: string) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: غير مصرح لك بتعديل أو حذف صور الأنشطة.');
      throw new Error(permCheck.reason || 'غير مصرح لك بتعديل أو حذف صور الأنشطة.');
    }

    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;

    try {
      const res = await apiDeleteAllGalleryPhotos(activityId, currentAdminSession, currentTenant);
      const targetAct = activities.find((a) => a.id === activityId);
      const updated = activities.map((a) =>
        a.id === activityId ? (res.activity || { ...a, galleryImages: [] }) : a
      );
      setActivities(updated);
      saveActivities(updated, true, currentTenant);

      if (editingActivity && editingActivity.id === activityId) {
        setEditingActivity({
          ...editingActivity,
          galleryImages: [],
        });
      }

      const updatedLogs = addAuditLog(
        'delete',
        'activity',
        `حذف جميع صور التوثيق الميداني (${targetAct?.galleryImages?.length || 0} صور) للنشاط الخيري: ${targetAct?.title || activityId}`,
        currentAdminSession?.fullName || settings.name || 'إدارة الجمعية'
      );
      setAuditLogs(updatedLogs);

      addToast('success', 'تم حذف جميع صور التوثيق الميداني للنشاط بنجاح.');
      return true;
    } catch (err: any) {
      addToast('error', err.message || 'تعذر حذف صور المعرض.');
      throw err;
    }
  };

  // ---------------- REFERENCE CONTENT VERSIONING HANDLERS ----------------
  const handlePublishReferenceActivities = async () => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: غير مصرح لك باعتماد أو نشر المحتوى المرجعي.');
      return;
    }

    try {
      const authorName = currentAdminSession?.fullName || 'إدارة جمعية النور للتنمية والتضامن (النموذج المعتمد)';
      // 1. Publish in local storage reference engine
      const meta = publishNewReferenceVersion(activities, authorName);
      
      // 2. Publish to backend server API
      await apiPublishReferenceVersion(activities, authorName, currentAdminSession);
      
      // 3. Log audit
      const updatedLogs = addAuditLog(
        'update',
        'activity',
        `اعتماد ونشر الإصدار المرجعي الرسمي (${meta.versionId}) لقسم أبرز الأعمال والأنشطة الخيرية لجميع المنصات`,
        authorName
      );
      setAuditLogs(updatedLogs);

      addToast('success', `تم اعتماد ونشر النسخة المرجعية (${meta.versionId}) لجمعية النور لجميع المنصات بنجاح! 🚀`);
    } catch (err: any) {
      addToast('error', err?.message || 'حدث خطأ أثناء نشر النسخة المرجعية.');
    }
  };

  const handleSyncReferenceActivities = async () => {
    try {
      const currentActive = getActiveTenantId();
      const synced = syncTenantReferenceActivities(currentActive);
      setActivities(synced);

      const currentVersion = getCurrentReferenceVersion();
      const updatedLogs = addAuditLog(
        'update',
        'activity',
        `مزامنة أحدث صور وفيديوهات قسم أبرز الأعمال من النموذج المعتمد لجمعية النور (${currentVersion.versionId})`,
        currentAdminSession?.fullName || 'مسؤول الجمعية'
      );
      setAuditLogs(updatedLogs);

      addToast('success', `تمت مزامنة أحدث الوسائط والصور من جمعية النور (${currentVersion.versionId}) مع حماية بياناتكم المالية! ✨`);
    } catch (err: any) {
      addToast('error', err?.message || 'حدث خطأ أثناء مزامنة المحتوى المرجعي.');
    }
  };

  // ---------------- MEMBER ACCOUNT & AUTH HANDLERS ----------------
  const handleMemberLogin = (
    member: Member,
    targetTenant?: AssociationTenant,
    accessMeta?: { isBoardMember?: boolean; canViewFinancialBalance?: boolean }
  ) => {
    if (!activeTenantId || activeTenantId === 'portal') {
      addToast(
        'error',
        'عذراً، لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية. يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».'
      );
      return;
    }

    if (
      (targetTenant?.id && targetTenant.id !== activeTenantId) ||
      (member.tenantId && member.tenantId !== activeTenantId)
    ) {
      addToast(
        'error',
        'عذراً، هذا الحساب مسجل لدى جمعية أخرى ولا يمكنك تسجيل الدخول إلا عبر واجهة الجمعية التي انخرطت فيها.'
      );
      return;
    }

    const targetTenantId = activeTenantId;

    // 1. Strictly revoke/clear any admin session or admin role so a member never gets admin privileges
    clearCurrentAdminSession(targetTenantId);
    saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, targetTenantId);
    setCurrentAdminSession(null);
    setRole('member');
    saveData(KEYS.ROLE, 'member');

    // 2. Update member record and save member session strictly for the current association
    const scopedMember: Member = {
      ...member,
      tenantId: member.tenantId || targetTenantId,
    };
    const updatedMembers = members.some((m) => m.id === scopedMember.id)
      ? members.map((m) => (m.id === scopedMember.id ? scopedMember : m))
      : [scopedMember, ...members];
    clearAllLocalMutationGuards();
    saveMembers(updatedMembers, targetTenantId, false);
    saveLoggedInMemberId(scopedMember.id, targetTenantId);
    if (typeof accessMeta?.isBoardMember === 'boolean') {
      setServerBalanceAccess({
        tenantId: targetTenantId,
        isBoardMember: accessMeta.isBoardMember,
        canViewFinancialBalance: Boolean(accessMeta.canViewFinancialBalance ?? accessMeta.isBoardMember),
      });
    } else {
      setServerBalanceAccess(null);
    }
    setMembers(updatedMembers);
    setLoggedInMember(scopedMember);
    setIsMemberAuthOpen(false);
    // Direct the member to the general public interface of the association they belong to
    setActiveTab('home');
    dispatchAuthoritativeResyncEvent('member_login');

    const updatedLogs = addAuditLog(
      'login',
      'member',
      `تسجيل دخول المنخرط: ${scopedMember.fullName} (${scopedMember.memberCode})`,
      scopedMember.fullName,
      undefined,
      undefined,
      targetTenantId
    );
    setAuditLogs(updatedLogs);

    try {
      confetti({
        particleCount: 70,
        spread: 60,
        origin: { y: 0.6 },
      });
    } catch (e) {}

    const assocName = targetTenant?.name || currentTenant.name;
    addToast('success', `مرحبًا بك يا ${scopedMember.fullName} في واجهة «${assocName}»!`);
  };

  const handleMemberRegistrationSuccess = async (newMember: Member, plainPassword?: string) => {
    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? currentTenant?.id || MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;

    // Ensure member role and clear any admin session
    clearCurrentAdminSession(cleanTenant);
    saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, cleanTenant);
    setCurrentAdminSession(null);
    setRole('member');
    saveData(KEYS.ROLE, 'member');

    // Add to members list and save to backend (forward transient password ONLY to backend for Firebase Auth enrollment)
    const updatedMembers = [newMember, ...members];
    setMembers(updatedMembers);
    await saveMembers(
      updatedMembers,
      cleanTenant,
      true,
      undefined,
      plainPassword ? { [newMember.id]: { password: plainPassword } } : undefined
    );

    // If there is an annual fee assigned, create corresponding financial record
    const fee = Number(newMember.annualFee) || 0;
    const chosenPaymentMethod = (newMember.membershipPaymentMethod as PaymentMethodType) || 'bank_transfer';
    if (fee > 0) {
      const feeDate = newMember.joinDate || new Date().toISOString().slice(0, 10);
      const feeOpId = `op-fee-${newMember.id}`;
      const feeContribId = `contrib-fee-${newMember.id}`;

      const newOperation: FinancialOperation = {
        id: feeOpId,
        code: `REC-${new Date().getFullYear()}-${newMember.memberCode}`,
        title: `واجب انخراط سنوي: ${newMember.fullName} (${newMember.memberCode})`,
        description: `واجب الانخراط السنوي عند التسجيل الذاتي بتاريخ ${feeDate}`,
        type: 'income',
        category: 'membership_fee',
        amount: fee,
        date: feeDate,
        memberId: newMember.id,
        memberName: newMember.fullName,
        paymentMethod: chosenPaymentMethod,
        status: 'pending',
        isPaid: false,
        paymentStatus: 'pending',
        addedBy: 'التسجيل الذاتي للمنخرط',
        createdAt: new Date().toISOString(),
        proofUrls: newMember.proofImageUrl ? [newMember.proofImageUrl] : (newMember.receiptUrl ? [newMember.receiptUrl] : undefined),
      };

      const newContrib: MemberContribution = {
        id: feeContribId,
        memberId: newMember.id,
        memberCode: newMember.memberCode,
        memberName: newMember.fullName,
        amount: fee,
        date: feeDate,
        time: new Date().toTimeString().slice(0, 8),
        createdAt: new Date().toISOString(),
        status: 'pending',
        isPaid: false,
        paymentStatus: 'pending',
        category: 'membership_fee',
        paymentMethod: chosenPaymentMethod,
        notes: `واجب الانخراط السنوي - تسجيل إلكتروني جديد (قيد المراجعة)`,
        financialOperationId: feeOpId,
        proofImageUrl: newMember.proofImageUrl || newMember.receiptUrl,
        receiptUrl: newMember.proofImageUrl || newMember.receiptUrl,
      };

      const updatedOps = [newOperation, ...operations];
      const updatedContribs = [newContrib, ...contributions];
      const reconciled = reconcileUnpaidContributionDeductions(updatedContribs, updatedOps, cleanTenant);

      await saveContributionsAndOperations(
        reconciled.reconciledContributions,
        reconciled.reconciledOperations,
        cleanTenant,
        reconciled.removedOperationIds
      );
      setContributions(reconciled.reconciledContributions);
      setOperations(reconciled.reconciledOperations);
    }

    // Add audit log
    const updatedLogs = addAuditLog(
      'create',
      'member',
      `تسجيل منخرط جديد ذاتياً عبر البوابة: ${newMember.fullName} (${newMember.memberCode}) - الهاتف: ${newMember.phone}`,
      newMember.fullName,
      undefined,
      undefined,
      cleanTenant
    );
    setAuditLogs(updatedLogs);

    if (newMember.status === 'active') {
      const loginIdentifier = newMember.username || newMember.phone || newMember.memberCode;
      let selfRegAuthRes: Awaited<ReturnType<typeof authenticatePlatformAccount>> | null = null;
      if (loginIdentifier && plainPassword) {
        selfRegAuthRes = await authenticatePlatformAccount(loginIdentifier, plainPassword, cleanTenant, {
          loginContext: 'association_member',
        }).catch(() => null);
      }

      if (typeof selfRegAuthRes?.isBoardMember === 'boolean') {
        setServerBalanceAccess({
          tenantId: cleanTenant,
          isBoardMember: selfRegAuthRes.isBoardMember,
          canViewFinancialBalance: Boolean(
            selfRegAuthRes.canViewFinancialBalance ?? selfRegAuthRes.isBoardMember
          ),
        });
      } else {
        setServerBalanceAccess(null);
      }

      // Log the approved active member in and direct to the association's general public interface
      setLoggedInMember(newMember);
      saveLoggedInMemberId(newMember.id, cleanTenant);
      setActiveTab('home');

      try {
        confetti({
          particleCount: 70,
          spread: 65,
          origin: { y: 0.6 },
        });
      } catch (e) {}

      addToast('success', `تهانينا يا ${newMember.fullName}! تم تسجيل طلب انخراطك بنجاح (${newMember.memberCode}) وإضافته إلى سجل المنخرطين بالجمعية.`);
    } else {
      setLoggedInMember(null);
      clearLoggedInMemberId(cleanTenant);
      clearTenantAuthToken(cleanTenant);
      setBoardMembers([]);
      clearStoredBoardMembersCache(cleanTenant);
      setActiveTab('home');
      addToast(
        'info',
        `تم تسجيل طلب انخراطك بنجاح (${newMember.memberCode}) وهو قيد المراجعة من طرف إدارة الجمعية. بمجرد اعتماد العضوية وتسجيل الدخول بحسابك ستتمكن من الاطلاع على أعضاء مكتب الجمعية.`
      );
    }
  };

  const handleMemberLogout = () => {
    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? currentTenant?.id || MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;
    const prevMemberTenantId = loggedInMember?.tenantId;
    firestoreSyncService.logout().catch(console.warn);
    setLoggedInMember(null);
    clearLoggedInMemberId(cleanTenant);
    clearTenantAuthToken(cleanTenant);
    if (prevMemberTenantId && prevMemberTenantId !== cleanTenant) {
      clearLoggedInMemberId(prevMemberTenantId);
      clearTenantAuthToken(prevMemberTenantId);
    }
    setBoardMembers([]);
    setServerBalanceAccess(null);
    clearStoredBoardMembersCache(cleanTenant);
    resetAllClientCachesOnAuthChange({ clearLocalDataCache: true, preserveLanguage: true });
    setSelectedActivityIdForView(null);
    setIsMemberAuthOpen(false);
    setIsAssociationLoginOpen(false);
    setActiveTab('home');
    try {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.searchParams.has('tab')) {
        currentUrl.searchParams.delete('tab');
        window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
      } else if (currentUrl.hash && currentUrl.hash.toLowerCase().includes('my-account')) {
        window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
      }
    } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
    dispatchAuthoritativeResyncEvent('member_logout');
    addToast('info', 'تم تسجيل الخروج من فضاء المنخرطين بنجاح.');
  };

  const handleUpdateMemberProfile = async (
    updatedData: Partial<Member>
  ): Promise<{ success: boolean; message: string }> => {
    if (!loggedInMember) {
      return { success: false, message: 'لم يتم العثور على جلسة المنخرط.' };
    }

    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;

    // Enforce strict Member Self-Edit Whitelist: member can ONLY update their own allowed personal fields
    const safePersonalUpdate: Partial<Member> = {};
    if (updatedData.fullName !== undefined) safePersonalUpdate.fullName = String(updatedData.fullName).trim();
    if (updatedData.phone !== undefined) safePersonalUpdate.phone = String(updatedData.phone).trim();
    if (updatedData.email !== undefined) safePersonalUpdate.email = updatedData.email ? String(updatedData.email).trim() : undefined;
    if (updatedData.cin !== undefined) safePersonalUpdate.cin = updatedData.cin ? String(updatedData.cin).trim() : undefined;
    if ((updatedData as any).city !== undefined) (safePersonalUpdate as any).city = (updatedData as any).city;
    if ((updatedData as any).address !== undefined) (safePersonalUpdate as any).address = (updatedData as any).address;
    if ((updatedData as any).profession !== undefined) (safePersonalUpdate as any).profession = (updatedData as any).profession;
    if ((updatedData as any).bio !== undefined) (safePersonalUpdate as any).bio = (updatedData as any).bio;
    if (updatedData.customFields !== undefined) safePersonalUpdate.customFields = updatedData.customFields;

    // Permanently upload avatar to Firebase Storage / Cloud Firestore media chunks if it is a base64 Data URL
    if ('avatarUrl' in updatedData) {
      let nextAvatar = updatedData.avatarUrl;
      if (typeof nextAvatar === 'string' && nextAvatar.startsWith('data:')) {
        try {
          nextAvatar = await ensurePermanentImageUrl(nextAvatar, `member_avatar_${loggedInMember.id}`);
        } catch (uploadErr: any) {
          const errMsg = uploadErr?.message || 'تعذر رفع الصورة الشخصية إلى التخزين السحابي.';
          addToast('error', errMsg);
          return { success: false, message: errMsg };
        }
      }
      safePersonalUpdate.avatarUrl = nextAvatar;
    }

    const updated: Member = {
      ...loggedInMember,
      ...safePersonalUpdate,
      id: loggedInMember.id,
      username: loggedInMember.username,
      memberCode: loggedInMember.memberCode,
      status: loggedInMember.status,
      joinDate: loggedInMember.joinDate,
    };

    const updatedMembers = members.map((m) => (m.id === loggedInMember.id ? updated : m));
    setMembers(updatedMembers);
    setLoggedInMember(updated);

    try {
      const [backendSaved] = await Promise.all([
        saveMembers(updatedMembers, cleanTenant, true),
        firestoreSyncService.syncMembersToFirestore(cleanTenant, [updated]).catch(() => false),
      ]);

      if (!backendSaved) {
        addToast('error', 'تعذر تأكيد حفظ التعديلات على الخادم. يرجى إعادة المحاولة.');
        return { success: false, message: 'تعذر تأكيد حفظ التعديلات على الخادم.' };
      }

      const updatedLogs = addAuditLog(
        'update',
        'member',
        `تحديث المنخرط (${updated.fullName}) لبيانات حسابه الشخصي`,
        updated.fullName
      );
      setAuditLogs(updatedLogs);

      addToast('success', 'تم حفظ وتحديث بيانات حسابك الشخصي ونشرها تلقائياً بنجاح!');
      return { success: true, message: 'تم حفظ وتحديث بيانات حسابك الشخصي بنجاح!' };
    } catch (err: any) {
      const msg = err?.message || 'حدث خطأ أثناء حفظ البيانات في قاعدة البيانات.';
      addToast('error', msg);
      return { success: false, message: msg };
    }
  };

  const handleChangeMemberPassword = async (
    currentPass: string,
    newPass: string
  ): Promise<{ success: boolean; message: string }> => {
    if (!loggedInMember) {
      return { success: false, message: 'لم يتم العثور على جلسة المنخرط.' };
    }

    const isValid = await verifyMemberPassword(
      currentPass,
      loggedInMember.passwordHash,
      loggedInMember.passwordSalt,
      loggedInMember
    );

    if (!isValid) {
      return { success: false, message: 'كلمة المرور الحالية غير صحيحة.' };
    }

    if (!newPass || newPass.trim().length < 4) {
      return { success: false, message: 'يجب أن تتكون كلمة المرور الجديدة من 4 أحرف أو أرقام على الأقل.' };
    }

    const cleanTenant =
      !activeTenantId || activeTenantId === 'portal'
        ? MASTER_TEMPLATE_TENANT_ID
        : activeTenantId;

    const salt = generateSalt();
    const hash = await hashPasswordWithSalt(newPass, salt);

    const updated: Member = {
      ...loggedInMember,
      passwordHash: hash,
      passwordSalt: salt,
    };

    const updatedMembers = members.map((m) => (m.id === loggedInMember.id ? updated : m));
    setMembers(updatedMembers);
    setLoggedInMember(updated);

    await Promise.all([
      saveMembers(updatedMembers, cleanTenant, true),
      firestoreSyncService.syncMembersToFirestore(cleanTenant, [updated]).catch(() => false),
    ]);

    const updatedLogs = addAuditLog(
      'update',
      'member',
      `تغيير كلمة المرور للحساب الشخصي: ${updated.fullName}`,
      updated.fullName
    );
    setAuditLogs(updatedLogs);

    addToast('success', 'تم تغيير وتأمين كلمة المرور وحفظها دائماً بنجاح! 🔒');
    return { success: true, message: 'تم تغيير وتحديث كلمة المرور بنجاح!' };
  };

  // ---------------- SETTINGS & RESTORE HANDLERS ----------------
  const handleUpdateSettings = async (newSettings: AssociationSettings): Promise<boolean> => {
    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const prevLogoUrl = settings?.logoUrl || '';
    const prevBannerUrl = settings?.bannerImageUrl || '';

    const resolvedIncomingBank = resolveEffectiveBankSettings(newSettings, settings);
    const preparedSettings: AssociationSettings = {
      ...newSettings,
      ribBank: resolvedIncomingBank.ribBank,
      ibanBank: resolvedIncomingBank.ibanBank,
      bankName: resolvedIncomingBank.bankName,
      associationDomains: normalizeAssociationDomains(newSettings.associationDomains),
    };

    // 1. Persist permanently to backend database FIRST and verify
    const res = await apiSyncSettings(preparedSettings, currentAdminSession, currentTenant);
    if (!res || !res.success || !res.settings) {
      addToast('error', res?.error || 'تعذر حفظ الإعدادات في قاعدة البيانات الدائمة.');
      return false;
    }

    const resolvedAuthBank = resolveEffectiveBankSettings(res.settings, preparedSettings);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const authoritativeSettings: AssociationSettings = {
      ...res.settings,
      ribBank: resolvedAuthBank.ribBank,
      ibanBank: resolvedAuthBank.ibanBank,
      bankName: resolvedAuthBank.bankName,
      associationDomains: normalizeAssociationDomains(res.settings.associationDomains ?? preparedSettings.associationDomains),
      updatedAt: (res.settings as any).updatedAt || nowIso,
    } as AssociationSettings;
    recordLocalMutationTimestamp(`tenant:${currentTenant}:settings`, now);
    recordLocalMutationTimestamp(`tenant_meta:${currentTenant}`, now);
    setSettingsTimestamp(now, currentTenant);
    saveSettings(authoritativeSettings, true, currentTenant);
    setSettings(authoritativeSettings);

    // Safely delete old replaced Firebase Storage logo/banner ONLY AFTER verified save
    safeDeleteOldStorageFileIfReplaced(prevLogoUrl, authoritativeSettings.logoUrl).catch(() => {});
    safeDeleteOldStorageFileIfReplaced(prevBannerUrl, authoritativeSettings.bannerImageUrl).catch(() => {});

    if (currentTenant && currentTenant !== 'portal') {
      const cleanAdminUsername =
        typeof authoritativeSettings.adminUsername === 'string'
          ? authoritativeSettings.adminUsername.trim()
          : '';
      updateTenantDetails(currentTenant, {
        name: authoritativeSettings.name,
        nameFr: authoritativeSettings.nameFr,
        nameEn: authoritativeSettings.nameEn,
        country: authoritativeSettings.country,
        currency: authoritativeSettings.currencyCode,
        defaultLanguage: authoritativeSettings.defaultLanguage,
        isAutoLanguage: authoritativeSettings.isAutoLanguage,
        isAutoCurrency: authoritativeSettings.isAutoCurrency,
        tagline: authoritativeSettings.tagline,
        logoUrl: authoritativeSettings.logoUrl,
        bannerImageUrl: authoritativeSettings.bannerImageUrl,
        ownerPhone: authoritativeSettings.phone,
        whatsapp: authoritativeSettings.whatsapp,
        rib: authoritativeSettings.ribBank,
        iban: authoritativeSettings.ibanBank || '',
        ibanBank: authoritativeSettings.ibanBank || '',
        bankName: authoritativeSettings.bankName,
        enablePublicDonations: authoritativeSettings.enablePublicDonations,
        associationDomains: authoritativeSettings.associationDomains,
        ...(cleanAdminUsername ? { ownerUsername: cleanAdminUsername } : {}),
      });

      if (
        preparedSettings.defaultLanguage !== settings?.defaultLanguage ||
        preparedSettings.isAutoLanguage !== settings?.isAutoLanguage
      ) {
        clearScopeOverride(currentTenant);
        setLanguageScope(currentTenant, {
          defaultLanguage: authoritativeSettings.defaultLanguage,
          country: authoritativeSettings.country || settings?.country,
          isAutoLanguage: authoritativeSettings.isAutoLanguage,
          enforceAssociationLanguage: true,
        });
      }

      if (
        (cleanAdminUsername || res.authToken) &&
        currentAdminSession &&
        currentAdminSession.type !== 'sub_admin' &&
        currentAdminSession.role !== 'secondary_admin'
      ) {
        const updatedSession: CurrentAdminSession = {
          ...currentAdminSession,
          ...(cleanAdminUsername ? { username: cleanAdminUsername } : {}),
          ...(res.authToken ? { token: res.authToken } : {}),
        };
        setCurrentAdminSession(updatedSession);
        saveCurrentAdminSession(updatedSession);
      }
    }

    if (res.passwordUpdated) {
      addToast(
        'success',
        res.message || 'تم تحديث كلمة المرور بنجاح وتفعيلها في نظام المصادقة (Firebase Authentication).'
      );
    }

    const updatedLogs = addAuditLog(
      'update',
      'settings',
      'تحديث الإعدادات العامة وهوية الجمعية',
      currentAdminSession?.fullName || authoritativeSettings.name || 'إدارة الجمعية'
    );
    setAuditLogs(updatedLogs);
    return true;
  };

  const handleUpdateRegistrationFields = async (fields: MemberRegistrationField[]) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'fields', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية تعديل حقول التسجيل.');
      return;
    }
    const normalized = ensureMandatoryPasswordFields(fields);
    // Immediately update UI state so the registration form reflects field visibility changes right away
    setRegistrationFields(normalized);
    const ok = await saveRegistrationFields(normalized, activeTenantId, true);
    if (!ok) {
      addToast('error', 'تعذر حفظ حقول التسجيل في قاعدة البيانات الدائمة. يرجى المحاولة مجدداً.');
      return;
    }
    addToast('success', 'تم حفظ وتحديث حقول التسجيل بشكل دائم في قاعدة البيانات الرئيسية!');
  };

  const handleUpdateBoardMembers = async (updated: BoardMember[]) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'boardMembers', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية تعديل أعضاء المكتب.');
      return;
    }
    const updatedIds = new Set((updated || []).map((bm) => bm.id));
    const removedBoardIds = (boardMembers || [])
      .filter((bm) => bm && bm.id && !updatedIds.has(bm.id))
      .map((bm) => bm.id);
    const ok = await saveBoardMembers(updated, activeTenantId, true, removedBoardIds);
    if (!ok) {
      addToast('error', 'تعذر حفظ قائمة أعضاء المكتب في قاعدة البيانات الدائمة. يرجى المحاولة مجدداً.');
      return;
    }
    setBoardMembers(updated);
    addToast('success', 'تم حفظ وتحديث قائمة أعضاء مكتب الجمعية بشكل دائم في قاعدة البيانات الرئيسية!');
  };

  const handleUpdateMemberCardSettings = async (cardSettings: MemberCardSettings) => {
    const ok = await saveMemberCardSettings(cardSettings, activeTenantId, true);
    if (!ok) {
      addToast('error', 'تعذر حفظ إعدادات بطاقة المنخرط في قاعدة البيانات الدائمة. يرجى المحاولة مجدداً.');
      return;
    }
    setMemberCardSettings(getStoredMemberCardSettings(activeTenantId));
    addToast('success', 'تم حفظ وتحديث تصميم وإعدادات بطاقة المنخرط بشكل دائم في قاعدة البيانات الرئيسية!');
  };

  const handleUpdateUIElements = async (updated: UIElementConfig[]) => {
    const currentTenant = (!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    setUIElementsTimestamp(Date.now(), currentTenant);
    saveUIElements(updated, currentTenant, true);
    setUIElements(updated);
    try {
      const res = await saveUIElementsListApi(updated, currentTenant, currentAdminSession?.fullName || 'الأدمن');
      if (res && res.success && Array.isArray(res.elements)) {
        setUIElements(res.elements);
        saveUIElements(res.elements, currentTenant, false);
        addToast('success', 'تم حفظ وتحديث إعدادات عناصر الواجهة بنجاح في قاعدة البيانات!');
      } else {
        addToast('error', 'تعذر حفظ إعدادات عناصر الواجهة في الخادم.');
      }
    } catch (err) {
      console.error(err);
      addToast('error', 'حدث خطأ أثناء حفظ إعدادات عناصر الواجهة.');
    }
  };

  // ---------------- POLLS & VOTING HANDLERS ----------------
  const handleUpdatePolls = (updated: Poll[]) => {
    savePolls(updated, activeTenantId);
    setPolls(updated);
    const cleanTenant = !activeTenantId || activeTenantId === 'portal' ? 'tenant_nour' : activeTenantId;
    const authToken = getEffectiveAuthTokenForTenant(cleanTenant);
    fetch(`/api/polls/sync?tenantId=${encodeURIComponent(cleanTenant)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': cleanTenant,
        ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({ polls: updated }),
    }).catch(console.warn);
  };

  const handleVote = async (pollId: string, vote: PollVote) => {
    const cleanTenant = !activeTenantId || activeTenantId === 'portal' ? 'tenant_nour' : activeTenantId;
    const result = recordPollVote(pollId, vote, cleanTenant);
    if (!result.success || !result.poll) {
      addToast('error', result.message || VOTING_RESTRICTED_MESSAGE);
      return;
    }

    const previousPolls = polls;
    const updated = polls.map((p) => (p.id === pollId ? result.poll! : p));
    setPolls(updated);

    const serverRes = await apiVotePoll(pollId, vote, cleanTenant);
    if (!serverRes.success) {
      setPolls(previousPolls);
      savePolls(previousPolls, cleanTenant);
      addToast('error', serverRes.error || VOTING_RESTRICTED_MESSAGE);
      return;
    }

    if (Array.isArray(serverRes.polls)) {
      setPolls(serverRes.polls);
    }

    addToast('success', result.message);

    const targetPoll = polls.find((p) => p.id === pollId);
    const logDesc = `مشاركة العضو (${vote.memberName}) في التصويت السري على القرار: "${targetPoll?.title || pollId}"`;
    const updatedLogs = addAuditLog('create', 'poll', logDesc, vote.memberName);
    setAuditLogs(updatedLogs);
  };

  const isUIElementVisible = (id: string) => {
    return isSectionVisibleForUser(id, {
      isAdmin: role === 'admin',
      isMember: !!loggedInMember,
      uiElements,
    });
  };

  // ---------------- CONTRIBUTIONS & SUBSCRIPTIONS HANDLERS ----------------
  const handleAddContribution = async (
    contributionData: Omit<MemberContribution, 'id' | 'createdAt'>
  ): Promise<{ success: boolean; message: string; contribution?: MemberContribution }> => {
    const isMembershipFee =
      contributionData.category === 'membership_fee' ||
      (contributionData.notes && contributionData.notes.includes('انخراط')) ||
      (contributionData.contributionTypeName && contributionData.contributionTypeName.includes('انخراط'));
    const finalStatus: ContributionStatus = isMembershipFee
      ? 'pending'
      : (contributionData.status || 'pending');

    const id = `contrib-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
    const newOpId = `op-contrib-${Date.now()}`;
    const resolvedState = resolveActualPaymentState({
      status: finalStatus,
      amount: contributionData.amount,
      isPaid: (contributionData as any).isPaid,
      paymentStatus: (contributionData as any).paymentStatus,
    });
    const isNowPaid = resolvedState === 'completed';
    const nextPayStatus = isNowPaid ? 'paid' : resolvedState;
    const isNowNeg = resolvedState === 'unpaid' || resolvedState === 'rejected';

    const newContribution: MemberContribution = {
      ...contributionData,
      id,
      status: finalStatus,
      isPaid: isNowPaid,
      paymentStatus: nextPayStatus as any,
      isNegative: isNowNeg,
      amountSign: isNowNeg ? '-' : '+',
      financialOperationId: newOpId,
      tenantId: contributionData.tenantId || activeTenantId,
      associationId: contributionData.associationId || activeTenantId,
      createdAt: new Date().toISOString(),
    };

    const updatedContribs = [newContribution, ...contributions];

    // Also register the linked income operation with synchronized actual payment status
    const newOperation: FinancialOperation = {
      id: newOpId,
      code: `OP-${new Date().getFullYear()}-${String(operations.length + 1).padStart(3, '0')}`,
      type: 'income',
      category: (contributionData.category as any) || 'membership_fee',
      title: `مساهمة/انخراط: ${contributionData.memberName} (${contributionData.memberCode})`,
      description: contributionData.notes || `مساهمة ذاتية من حساب المنخرط (${contributionData.paymentMethod})`,
      amount: Number(contributionData.amount),
      date: contributionData.date || new Date().toISOString().slice(0, 10),
      memberId: contributionData.memberId,
      memberName: contributionData.memberName,
      paymentMethod: contributionData.paymentMethod,
      status: resolvedState,
      isPaid: isNowPaid,
      paymentStatus: nextPayStatus as any,
      addedBy: contributionData.memberName,
      createdAt: new Date().toISOString(),
      tenantId: activeTenantId,
      associationId: activeTenantId,
    };
    const updatedOps = [newOperation, ...operations];

    // Reconcile operation payment statuses and balance calculation
    const {
      reconciledContributions,
      reconciledOperations,
      removedOperationIds,
    } = reconcileUnpaidContributionDeductions(updatedContribs, updatedOps, activeTenantId);

    setContributions(reconciledContributions);
    setOperations(reconciledOperations);
    await saveContributionsAndOperations(
      reconciledContributions,
      reconciledOperations,
      activeTenantId,
      removedOperationIds
    );

    // Audit log
    const updatedLogs = addAuditLog(
      'create',
      'member',
      `تسجيل مساهمة/انخراط جديد للمنخرط ${contributionData.memberName} (${contributionData.memberCode}) بمبلغ ${contributionData.amount} ${assocCurrLabel} (${isNowPaid ? 'مكتملة وموثقة' : 'قيد المراجعة والتحقق'})`,
      contributionData.memberName,
      undefined,
      undefined,
      activeTenantId
    );
    setAuditLogs(updatedLogs);

    addToast(
      'success',
      isNowPaid
        ? `تم تسجيل وتوثيق مساهمتك بمبلغ ${contributionData.amount} ${assocCurrLabel} بنجاح!`
        : `تم تسجيل مساهمتك بمبلغ ${contributionData.amount} ${assocCurrLabel} وهي الآن «قيد المراجعة» حتى التحقق من الدفع.`
    );
    return {
      success: true,
      message: isNowPaid
        ? 'تم تسجيل وتوثيق المساهمة بنجاح!'
        : 'تم تسجيل المساهمة بنجاح وهي قيد المراجعة حتى تأكيد الدفع.',
      contribution: newContribution,
    };
  };

  const handleUpdateContributionStatus = async (id: string, newStatus: ContributionStatus) => {
    const permCheck = checkAdminPermission(currentAdminSession, subAdmins, 'contributions', 'canEdit');
    if (!permCheck.allowed) {
      addToast('error', permCheck.reason || 'تم رفض العملية أمنياً: لا تملك صلاحية تعديل حالة المساهمات.');
      return;
    }

    const targetTenant =
      !activeTenantId || activeTenantId === 'portal' ? MASTER_TEMPLATE_TENANT_ID : activeTenantId;
    const nowIso = new Date().toISOString();

    const isNowUnpaid = isUnpaidContributionStatus(newStatus);
    const isNowNegative = isNowUnpaid || newStatus === 'rejected';
    const nextAmountSign: '+' | '-' = isNowNegative ? '-' : '+';
    const nextPaymentStatus = isNowUnpaid
      ? 'unpaid'
      : newStatus === 'completed'
      ? 'paid'
      : newStatus === 'rejected'
      ? 'rejected'
      : 'pending';
    const nextIsPaid = newStatus === 'completed' && !isNowNegative;

    const targetContrib = contributions.find(
      (c) =>
        c.id === id ||
        c.id === `contrib-don-${id}` ||
        c.financialOperationId === `op-camp-${id}`
    );

    // Handle campaign-only contributions (e.g., seeded sample campaign donations not duplicated into MemberContribution)
    if (!targetContrib) {
      const targetCc = campaignContributions.find((cc) => cc.id === id);
      if (!targetCc) return;

      const resolvedCcState = resolveActualPaymentState(targetCc);
      const normalizedTargetState = isNowUnpaid ? 'unpaid' : newStatus;
      if (
        resolvedCcState === normalizedTargetState &&
        targetCc.status === normalizedTargetState &&
        Boolean(targetCc.isNegative) === isNowNegative &&
        (targetCc.amountSign || '+') === nextAmountSign &&
        Boolean(targetCc.isPaid) === nextIsPaid
      ) {
        return;
      }

      const updatedCc = campaignContributions.map((cc) =>
        cc.id === targetCc.id
          ? {
              ...cc,
              status: normalizedTargetState as any,
              isNegative: isNowNegative,
              amountSign: nextAmountSign,
              paymentStatus: nextPaymentStatus as any,
              isPaid: nextIsPaid,
              updatedAt: nowIso,
              _updatedAt: nowIso,
            }
          : cc
      );
      setCampaignContributions(updatedCc);
      saveCampaignContributions(updatedCc, targetTenant);
      const recalcCampaigns = recalculateCampaignsFromContributions(campaigns, updatedCc);
      setCampaigns(recalcCampaigns);
      saveCampaigns(recalcCampaigns, targetTenant);
      await Promise.all([
        campaignsApi.saveContributions(updatedCc, targetTenant).catch(() => {}),
        campaignsApi.saveCampaigns(recalcCampaigns, targetTenant).catch(() => {}),
      ]);
      addToast('success', 'تم تحديث وحفظ حالة المساهمة ومزامنتها في السجل المالي وسجل الشفافية بنجاح.');
      return;
    }

    const resolvedId = targetContrib.id;
    const resolvedCurrentState = resolveActualPaymentState(targetContrib);
    const normalizedTargetState = isNowUnpaid ? 'unpaid' : newStatus;

    if (
      resolvedCurrentState === normalizedTargetState &&
      targetContrib.status === normalizedTargetState &&
      Boolean(targetContrib.isNegative) === isNowNegative &&
      (targetContrib.amountSign || '+') === nextAmountSign &&
      Boolean(targetContrib.isPaid) === nextIsPaid
    ) {
      return;
    }

    const statusPatch: Partial<MemberContribution> & { status: ContributionStatus } = {
      status: normalizedTargetState,
      isNegative: isNowNegative,
      amountSign: nextAmountSign,
      paymentStatus: nextPaymentStatus,
      isPaid: nextIsPaid,
      updatedAt: nowIso,
      _updatedAt: nowIso,
      tenantId: targetTenant,
      associationId: targetTenant,
    };

    const updatedTargetContrib: MemberContribution = {
      ...targetContrib,
      ...statusPatch,
    };

    // Guard against stale in-flight GETs or out-of-order Firestore snapshots immediately
    registerPendingContributionStatusUpdate(targetTenant, resolvedId, statusPatch, nowIso);

    const updatedContribs = contributions.map((c) => (c.id === resolvedId ? updatedTargetContrib : c));

    // Always reconcile linked FinancialOperation payment fields across every status transition
    // (completed <-> pending <-> unpaid <-> rejected) so operational balances stay synchronized.
    const needsOpReconcile = true;
    const reconciled = reconcileUnpaidContributionDeductions(updatedContribs, operations, targetTenant);
    const nextReconciledContribs = reconciled.reconciledContributions;
    const nextReconciledOps = reconciled.reconciledOperations;
    setOperations(nextReconciledOps);
    saveData(getScopedKey(KEYS.OPERATIONS, targetTenant), nextReconciledOps);

    // Immediate optimistic state update using functional updater so rapid edits never clobber each other
    setContributions((prev) =>
      prev.map((c) => (c.id === resolvedId ? { ...c, ...statusPatch } : c))
    );
    saveData(getScopedKey(KEYS.CONTRIBUTIONS, targetTenant), nextReconciledContribs);

    // Sync payment status to any linked CampaignContribution so transparency totals update consistently
    const linkedCcId = resolvedId.startsWith('contrib-don-')
      ? resolvedId.replace('contrib-don-', '')
      : targetContrib.financialOperationId?.startsWith('op-camp-')
      ? targetContrib.financialOperationId.replace('op-camp-', '')
      : resolvedId;

    const hasLinkedCc = campaignContributions.some((cc) => cc.id === linkedCcId);
    const linkedCampaignTasks: Promise<any>[] = [];
    if (hasLinkedCc) {
      const normalizedCcStatus = isNowUnpaid ? ('unpaid' as const) : newStatus;
      const updatedCc = campaignContributions.map((cc) =>
        cc.id === linkedCcId
          ? {
              ...cc,
              status: normalizedCcStatus,
              isNegative: isNowNegative,
              amountSign: nextAmountSign,
              paymentStatus: nextPaymentStatus,
              isPaid: nextIsPaid,
              updatedAt: nowIso,
              _updatedAt: nowIso,
            }
          : cc
      );
      setCampaignContributions(updatedCc);
      saveCampaignContributions(updatedCc, targetTenant);
      const recalcCampaigns = recalculateCampaignsFromContributions(campaigns, updatedCc);
      setCampaigns(recalcCampaigns);
      saveCampaigns(recalcCampaigns, targetTenant);
      linkedCampaignTasks.push(
        campaignsApi.saveContributions(updatedCc, targetTenant).catch(() => {}),
        campaignsApi.saveCampaigns(recalcCampaigns, targetTenant).catch(() => {})
      );
    }

    // Await atomic permanent persistence to backend disk + Cloud Firestore
    const [persistResult] = await Promise.all([
      updateContributionStatusPersisted(
        resolvedId,
        normalizedTargetState,
        updatedTargetContrib,
        targetTenant,
        currentAdminSession
      ),
      ...linkedCampaignTasks,
    ]);

    const authoritativeUpdatedAtIso =
      persistResult.updatedAt ||
      persistResult.contribution?.updatedAt ||
      persistResult.contribution?._updatedAt ||
      nowIso;
    markPendingContributionStatusSettled(
      targetTenant,
      resolvedId,
      nowIso,
      persistResult.success,
      authoritativeUpdatedAtIso
    );

    if (!persistResult.success) {
      // Revert optimistic UI state if database persistence failed so UI always matches DB
      setContributions((prev) =>
        prev.map((c) => (c.id === resolvedId ? targetContrib : c))
      );
      saveData(
        getScopedKey(KEYS.CONTRIBUTIONS, targetTenant),
        contributions
      );
      if (needsOpReconcile) {
        setOperations(operations);
        saveData(getScopedKey(KEYS.OPERATIONS, targetTenant), operations);
      }
      addToast('error', persistResult.error || 'تعذر حفظ تغيير الحالة في قاعدة البيانات. يرجى المحاولة مجدداً.');
      return;
    }

    if (Array.isArray(persistResult.contributions)) {
      const guardedList = applyPendingContributionStatusUpdates(targetTenant, persistResult.contributions);
      setContributions(guardedList);
      saveData(getScopedKey(KEYS.CONTRIBUTIONS, targetTenant), guardedList);
    }
    if (needsOpReconcile && Array.isArray(persistResult.operations)) {
      const calculatedOps = calculateFinancials(persistResult.operations).processedOperations;
      setOperations(calculatedOps);
      saveData(getScopedKey(KEYS.OPERATIONS, targetTenant), calculatedOps);
    }

    const amountNum = Number(targetContrib.amount) || 0;
    const finalContribsForBalance = Array.isArray(persistResult.contributions)
      ? applyPendingContributionStatusUpdates(targetTenant, persistResult.contributions)
      : nextReconciledContribs;
    const finalOpsForBalance =
      needsOpReconcile && Array.isArray(persistResult.operations)
        ? persistResult.operations
        : nextReconciledOps;
    const finalCampaignContribsForBalance = hasLinkedCc
      ? campaignContributions.map((cc) =>
          cc.id === linkedCcId
            ? {
                ...cc,
                status: isNowUnpaid ? ('unpaid' as const) : newStatus,
                isNegative: isNowNegative,
                amountSign: nextAmountSign,
                paymentStatus: nextPaymentStatus,
                isPaid: nextIsPaid,
                updatedAt: nowIso,
                _updatedAt: nowIso,
              }
            : cc
        )
      : campaignContributions;
    const newFinancials = calculateUnifiedAssociationFinancials({
      operations: finalOpsForBalance,
      contributions: finalContribsForBalance,
      campaignContributions: finalCampaignContribsForBalance,
      contributionTypes,
      campaigns,
      tenantId: targetTenant,
    });
    const adminActorName = currentAdminSession?.fullName || 'إدارة الجمعية';

    const statusLabel =
      newStatus === 'completed'
        ? 'مكتملة وموثقة'
        : newStatus === 'pending'
        ? 'قيد المراجعة'
        : isNowUnpaid
        ? 'لم يتم الدفع'
        : 'مرفوضة';

    if (newStatus === 'completed' && resolvedCurrentState !== 'completed') {
      const updatedLogs = addAuditLog(
        'update',
        'operation',
        `اعتماد وتأكيد دفع مساهمة المنخرط ${targetContrib.memberName} (${targetContrib.memberCode}) بمبلغ ${amountNum.toLocaleString()} ${assocCurrLabel} وإدراجها في رصيد المساهمات المعتمدة والمكتملة (الرصيد الجديد: ${newFinancials.currentBalance.toLocaleString()} ${assocCurrLabel})`,
        adminActorName,
        currentAdminSession?.type,
        currentAdminSession?.phone,
        targetTenant
      );
      setAuditLogs(updatedLogs);
      addToast(
        'success',
        `تم تأكيد الدفع وإدراج مبلغ ${amountNum.toLocaleString()} ${assocCurrLabel} ضمن رصيد المساهمات المعتمدة والمكتملة.`
      );
    } else if (resolvedCurrentState === 'completed' || isNowUnpaid) {
      const updatedLogs = addAuditLog(
        'update',
        'operation',
        `تغيير حالة مساهمة المنخرط ${targetContrib.memberName} (${targetContrib.memberCode}) إلى «${statusLabel}» واستبعاد مبلغ ${amountNum.toLocaleString()} ${assocCurrLabel} من رصيد المساهمات المعتمدة والمكتملة (الرصيد الجديد: ${newFinancials.currentBalance.toLocaleString()} ${assocCurrLabel})`,
        adminActorName,
        currentAdminSession?.type,
        currentAdminSession?.phone,
        targetTenant
      );
      setAuditLogs(updatedLogs);
      addToast(
        'info',
        `تم تحديث الحالة إلى «${statusLabel}» واستبعاد مبلغ ${amountNum.toLocaleString()} ${assocCurrLabel} من رصيد المساهمات المعتمدة والمكتملة.`
      );
    } else {
      addToast('success', `تم تحديث وحفظ حالة المساهمة إلى «${statusLabel}» بنجاح`);
    }
  };

  const handleDeleteContribution = async (_id: string) => {
    addToast('error', 'تم منع حذف المساهمات والانخراطات نهائياً لأدمن الجمعية حفاظاً على سلامة السجل المالي.');
    return;
  };

  const handleRefreshTransparencyRecords = async () => {
    try {
      const rawActive = getActiveTenantId();
      const currentActive = (!rawActive || rawActive === 'portal') ? MASTER_TEMPLATE_TENANT_ID : rawActive;
      const [syncedRecords, remoteCampaignContribs, remoteCampaigns] = await Promise.all([
        syncTenantRecordsFromBackend(currentActive).catch(() => null),
        campaignsApi.getContributions(undefined, currentActive).catch(() => []),
        campaignsApi.getCampaigns(currentActive).catch(() => []),
      ]);
      if (syncedRecords) {
        if (Array.isArray(syncedRecords.contributions)) {
          setContributions(applyPendingContributionStatusUpdates(currentActive, syncedRecords.contributions));
        }
        if (Array.isArray(syncedRecords.operations)) {
          setOperations(calculateFinancials(syncedRecords.operations).processedOperations);
        }
      }
      if (remoteCampaignContribs && Array.isArray(remoteCampaignContribs)) {
        setCampaignContributions(remoteCampaignContribs);
      }
      if (remoteCampaigns && Array.isArray(remoteCampaigns)) {
        setCampaigns(remoteCampaigns);
      }
      addToast('success', 'تم تحديث سجل الشفافية والمساهمات المباشر بنجاح!');
    } catch (err) {
      console.warn('Failed to refresh transparency records:', err);
      addToast('info', 'تم التحقق من مطابقة سجل الشفافية.');
    }
  };

  const handleResetDefaults = () => {
    resetToDefaults();
    setMembers(getStoredMembers());
    setBoardMembers(getStoredBoardMembers());
    setContributions(getStoredContributions());
    setOperations(getStoredOperations());
    setActivities(getStoredActivities());
    setAuditLogs(getStoredAuditLogs());
    setSettings(getStoredSettings());
    setRegistrationFields(getStoredRegistrationFields());
    setMemberCardSettings(getStoredMemberCardSettings());
    setUIElements(getStoredUIElements());
    setPolls(getStoredPolls());
    setCampaigns(getStoredCampaigns());
    setCampaignContributions(getStoredCampaignContributions());
    setContributionTypes(getStoredContributionTypes());
    addToast('info', 'تمت استعادة البيانات النموذجية الأولية للجمعية بما في ذلك حملات التبرع.');
  };

  const handleImportBackup = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const parsed = JSON.parse(content);
        if (parsed.members && parsed.operations) {
          saveMembers(parsed.members);
          if (parsed.boardMembers) saveBoardMembers(parsed.boardMembers);
          if (parsed.contributions) saveContributions(parsed.contributions);
          saveOperations(parsed.operations);
          if (parsed.activities) saveActivities(parsed.activities);
          if (parsed.settings) saveSettings(parsed.settings);
          if (parsed.auditLogs) saveAuditLogs(parsed.auditLogs);
          if (parsed.registrationFields) saveRegistrationFields(parsed.registrationFields);
          if (parsed.memberCardSettings) saveMemberCardSettings(parsed.memberCardSettings);
          if (parsed.uiElements) saveUIElements(parsed.uiElements);
          if (parsed.polls) savePolls(parsed.polls);
          if (parsed.campaigns) saveCampaigns(parsed.campaigns);
          if (parsed.campaignContributions) saveCampaignContributions(parsed.campaignContributions);
          if (parsed.contributionTypes) saveContributionTypes(parsed.contributionTypes);

          setMembers(parsed.members);
          setBoardMembers(parsed.boardMembers || getStoredBoardMembers());
          setContributions(parsed.contributions || getStoredContributions());
          setOperations(parsed.operations);
          setActivities(parsed.activities || []);
          setSettings(parsed.settings || getStoredSettings());
          setAuditLogs(parsed.auditLogs || []);
          setRegistrationFields(parsed.registrationFields || getStoredRegistrationFields());
          setMemberCardSettings(parsed.memberCardSettings || getStoredMemberCardSettings());
          setUIElements(parsed.uiElements || getStoredUIElements());
          setPolls(parsed.polls || getStoredPolls());
          if (parsed.campaigns) setCampaigns(parsed.campaigns);
          if (parsed.campaignContributions) setCampaignContributions(parsed.campaignContributions);
          if (parsed.contributionTypes) setContributionTypes(parsed.contributionTypes);

          addToast('success', 'تم استيراد النسخة الاحتياطية بنجاح!');
        } else {
          addToast('error', 'صيغة ملف النسخة الاحتياطية غير متوافقة.');
        }
      } catch (err) {
        addToast('error', 'حدث خطأ أثناء قراءة ملف النسخة الاحتياطية.');
      }
    };
    reader.readAsText(file);
  };

  // 1. SaaS Main Platform Portal View
  if (activeTenantId === 'portal') {
    const activePortalMasterSession = getMasterAdminSession();
    if (
      isMasterAdminOpen &&
      activePortalMasterSession &&
      (activePortalMasterSession.isMaster ||
        activePortalMasterSession.role === 'super_admin' ||
        activePortalMasterSession.role === 'secondary_admin')
    ) {
      return (
        <div className="min-h-screen bg-slate-900 text-white" dir={dir}>
          <SafeBoundary label="MasterPlatformAdmin">
            <Suspense fallback={<div className="min-h-screen bg-slate-900 flex items-center justify-center"><div className="w-10 h-10 rounded-full border-4 border-emerald-500 border-t-transparent animate-spin" /></div>}>
              <MasterPlatformAdmin
                onBackToPortal={handleBackToPortal}
                onSwitchToTenant={handleSwitchToTenantFromMasterAdmin}
                onOpenCreateWizard={() => setIsCreateWizardOpen(true)}
                onShowToast={(msg, type) => addToast(type, msg)}
              />
            </Suspense>
          </SafeBoundary>
          {isCreateWizardOpen && (
            <SafeBoundary silent label="CreateAssociationWizardModal">
              <Suspense fallback={null}>
                <CreateAssociationWizardModal
                  isOpen={isCreateWizardOpen}
                  onClose={() => setIsCreateWizardOpen(false)}
                  onAssociationCreated={(newTenant) => {
                    setIsCreateWizardOpen(false);
                    setTenantsVersion((v) => v + 1);
                    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: getAllTenants() }));
                    addToast('success', `تم تدشين وحفظ منصة «${newTenant.name}» بشكل دائم وظهرت الآن في قائمة الجمعيات!`);
                  }}
                />
              </Suspense>
            </SafeBoundary>
          )}
          <SafeBoundary silent label="SyomaxSmartAssistant">
            <Suspense fallback={null}>
              <SyomaxSmartAssistant
                context={{
                  viewScope: 'master_admin',
                  userRole: 'platform_admin',
                  tenantId: 'portal',
                  tenantName: 'SYOMAX',
                  activeSection: 'master_admin',
                }}
                lang={lang}
                hasMobileBottomNav={false}
              />
            </Suspense>
          </SafeBoundary>
          {globalVerifiedPaymentOverlay}
          <Toast toasts={toasts} onDismiss={dismissToast} />
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-slate-50 text-slate-800" dir={dir}>
        <SafeBoundary label="MainPlatformPortal">
          <MainPlatformPortal
            onSelectTenant={switchTenant}
            onOpenCreateWizard={() => setIsCreateWizardOpen(true)}
            onOpenMasterAdmin={() => setIsMasterAdminAuthModalOpen(true)}
            onOpenLoginModal={() => setIsAssociationLoginOpen(true)}
            onDirectDonate={handleDirectDonateToAssociation}
            initialDonationsOpen={isDonationsPageOpenInPortal}
            activePublicPage={activePublicPage}
            onNavigatePublicPage={navigatePublicPage}
            onDonationsPageOpenChange={(isOpen) => {
              setIsDonationsPageOpenInPortal(isOpen);
              setActivePublicPage(isOpen ? 'donations' : 'home');
              if (typeof window !== 'undefined') {
                try {
                  const targetPath = isOpen ? '/donations' : '/';
                  const currentFull = `${window.location.pathname}${window.location.search}`;
                  if (currentFull !== targetPath) {
                    window.history.pushState(
                      { tenantId: 'portal', publicPage: isOpen ? 'donations' : 'home', donations: isOpen },
                      '',
                      targetPath
                    );
                  }
                } catch {}
              }
              if (!isOpen) {
                setReturnToDonations(false);
                try {
                  sessionStorage.removeItem('nav_from_donations');
                } catch {}
              }
            }}
          />
        </SafeBoundary>
        {isCreateWizardOpen && (
          <SafeBoundary silent label="CreateAssociationWizardModal">
            <Suspense fallback={null}>
              <CreateAssociationWizardModal
                isOpen={isCreateWizardOpen}
                onClose={() => setIsCreateWizardOpen(false)}
                onAssociationCreated={(newTenant) => {
                  setIsCreateWizardOpen(false);
                  applyAssociationDefaultLanguageIfAuto(newTenant.defaultLanguage, newTenant.country);
                  switchTenant(newTenant.id, false, newTenant);
                  if (newTenant.status === 'active') {
                    const ownerSession = getStoredCurrentAdminSession(newTenant.id);
                    if (ownerSession) {
                      setCurrentAdminSession(ownerSession);
                      setRole('admin');
                    }
                    addToast('success', `تم إنشاء وتفعيل منصة «${newTenant.name}» وحفظها بنجاح!`);
                  } else {
                    setCurrentAdminSession(null);
                    setRole('member');
                    setActiveTab('home');
                    addToast('info', `تم إنشاء منصة «${newTenant.name}» بحالة «في انتظار الدفع». يرجى تسديد مبلغ الاشتراك المطلوب لتفعيل المنصة بعد التحقق وموافقة الإدارة العامة.`);
                  }
                }}
              />
            </Suspense>
          </SafeBoundary>
        )}
        {isAssociationLoginOpen && (
          <SafeBoundary silent label="AssociationLoginModal">
            <Suspense fallback={null}>
              <AssociationLoginModal
                isOpen={isAssociationLoginOpen}
                onClose={() => setIsAssociationLoginOpen(false)}
                onLoginSuccess={handleAssociationLoginSuccess}
                onOpenCreateWizard={() => {
                  setIsAssociationLoginOpen(false);
                  setIsCreateWizardOpen(true);
                }}
                onShowToast={(msg, type) => addToast(type, msg)}
              />
            </Suspense>
          </SafeBoundary>
        )}
        {isMasterAdminAuthModalOpen && (
          <SafeBoundary silent label="MasterAdminAuthModal">
            <Suspense fallback={null}>
              <MasterAdminAuthModal
                isOpen={isMasterAdminAuthModalOpen}
                onClose={() => setIsMasterAdminAuthModalOpen(false)}
                onSuccess={() => {
                  setIsMasterAdminAuthModalOpen(false);
                  setIsMasterAdminOpen(true);
                }}
                onShowToast={(msg, type) => addToast(type, msg)}
              />
            </Suspense>
          </SafeBoundary>
        )}
        {donationModalCampaign && (
          <SafeBoundary silent label="CampaignDonationModal">
            <Suspense fallback={null}>
              <CampaignDonationModal
                isOpen={Boolean(donationModalCampaign)}
                onClose={() => setDonationModalCampaign(null)}
                campaign={donationModalCampaign}
                contributionTypes={
                  donationModalCampaign.tenantId && donationModalCampaign.tenantId !== activeTenantId
                    ? getStoredContributionTypes(donationModalCampaign.tenantId)
                    : contributionTypes
                }
                presetAmounts={getStoredDonationPresets(donationModalCampaign.tenantId || activeTenantId)}
                settings={
                  donationModalCampaign.tenantId && donationModalCampaign.tenantId !== activeTenantId
                    ? getStoredSettings(donationModalCampaign.tenantId)
                    : settings
                }
                associationId={
                  donationModalCampaign.tenantId ||
                  donationModalCampaign.associationId ||
                  (activeTenantId !== 'portal' ? activeTenantId : 'tenant_nour')
                }
                addToast={addToast}
                onDonationSuccess={(newContrib, updatedCamp, targetTenant) => {
                  handleDonationCompleted(newContrib, updatedCamp, targetTenant);
                }}
              />
            </Suspense>
          </SafeBoundary>
        )}
        <SafeBoundary silent label="SyomaxSmartAssistant">
          <Suspense fallback={null}>
            <SyomaxSmartAssistant
              context={{
                viewScope: 'portal',
                userRole: 'visitor',
                tenantId: 'portal',
                tenantName: 'SYOMAX',
                activeSection: activePublicPage,
              }}
              lang={lang}
              hasMobileBottomNav={false}
            />
          </Suspense>
        </SafeBoundary>
        {globalVerifiedPaymentOverlay}
        <Toast toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // 2. Individual Association Platform View (Scoped Tenant)
  const activeTenantMasterSession = getMasterAdminSession();
  if (
    isMasterAdminOpen &&
    activeTenantMasterSession &&
    (activeTenantMasterSession.isMaster ||
      activeTenantMasterSession.role === 'super_admin' ||
      activeTenantMasterSession.role === 'secondary_admin')
  ) {
    return (
      <div className="min-h-screen bg-slate-900 text-white" dir={dir}>
        <Suspense fallback={<div className="min-h-screen bg-slate-900 flex items-center justify-center"><div className="w-10 h-10 rounded-full border-4 border-emerald-500 border-t-transparent animate-spin" /></div>}>
          <MasterPlatformAdmin
            onBackToPortal={handleBackToPortal}
            onSwitchToTenant={handleSwitchToTenantFromMasterAdmin}
            onOpenCreateWizard={() => setIsCreateWizardOpen(true)}
            onShowToast={(msg, type) => addToast(type, msg)}
          />
        </Suspense>
        {isCreateWizardOpen && (
          <Suspense fallback={null}>
            <CreateAssociationWizardModal
              isOpen={isCreateWizardOpen}
              onClose={() => setIsCreateWizardOpen(false)}
              onAssociationCreated={(newTenant) => {
                setIsCreateWizardOpen(false);
                setTenantsVersion((v) => v + 1);
                window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: getAllTenants() }));
                addToast('success', `تم تدشين وحفظ منصة «${newTenant.name}» بشكل دائم وظهرت الآن في قائمة الجمعيات!`);
              }}
            />
          </Suspense>
        )}
        <Suspense fallback={null}>
          <SyomaxSmartAssistant
            context={{
              viewScope: 'master_admin',
              userRole: 'platform_admin',
              tenantId: 'portal',
              tenantName: 'SYOMAX',
              activeSection: 'master_admin',
            }}
            lang={lang}
            hasMobileBottomNav={false}
          />
        </Suspense>
        <Toast toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // Check if current user is the Master Super Admin entering the control panel
  const masterAdminSession = getMasterAdminSession();
  const isMasterAdminEnteringDashboard =
    role === 'admin' && currentAdminSession?.isMasterPlatformAdmin === true;

  // Authoritative permission check for printing the official financial statement ("طباعة كشف مالي رسمي")
  // Allowed ONLY for verified association admins (or master platform admin in dashboard) and logged-in active registered members
  const hasValidAssociationAdminSession =
    !loggedInMember &&
    isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins);
  const isAuthenticatedRegisteredMember = Boolean(
    loggedInMember && loggedInMember.status === 'active'
  );
  const canPrintOfficialReport = canPrintOfficialFinancialReport({
    isAdmin: hasValidAssociationAdminSession || isMasterAdminEnteringDashboard,
    isMember: isAuthenticatedRegisteredMember,
  });

  const handleOpenOfficialFinancialReport = () => {
    if (!canPrintOfficialReport) {
      return;
    }
    setReceiptModalData({ type: 'financial_statement' });
  };

  // If the association is in pending_subscription or pending_activation status (and not Master Admin), show the activation screen
  if (
    (currentTenant.status === 'pending_subscription' || currentTenant.status === 'pending_activation') &&
    !isMasterAdminEnteringDashboard
  ) {
    return (
      <div className="min-h-screen bg-slate-900 text-white" dir={dir}>
        <PlatformActivationScreen
          tenant={currentTenant}
          isNewlyCreated={true}
          onBackToPortal={returnToDonations ? handleBackToDonations : handleBackToPortal}
          onLogout={returnToDonations ? handleBackToDonations : handleBackToPortal}
          onActivated={() => {
            setTenantsVersion((v) => v + 1);
            const updated = getTenantById(currentTenant.id);
            if (updated && updated.status === 'active') {
              const ownerSession = getStoredCurrentAdminSession(currentTenant.id);
              if (ownerSession) {
                setCurrentAdminSession(ownerSession);
                setRole('admin');
                saveData(KEYS.ROLE, 'admin');
                setActiveTab('admin');
              }
              addToast('success', 'تم تفعيل منصة جمعيتك بنجاح بعد موافقة الإدارة العامة! أهلاً بك في لوحة التحكم.');
            }
          }}
        />
        <CreateAssociationWizardModal
          isOpen={isCreateWizardOpen}
          onClose={() => setIsCreateWizardOpen(false)}
          onAssociationCreated={(newTenant) => {
            setIsCreateWizardOpen(false);
            applyAssociationDefaultLanguageIfAuto(newTenant.defaultLanguage, newTenant.country);
            switchTenant(newTenant.id, false, newTenant);
            addToast('info', `تم إنشاء منصة «${newTenant.name}» بحالة «في انتظار الدفع». يرجى تسديد مبلغ الاشتراك المطلوب لتفعيل المنصة.`);
          }}
        />
        <SyomaxSmartAssistant
          context={{
            viewScope: 'association_public',
            userRole: 'association_admin',
            tenantId: currentTenant.id,
            tenantName: currentTenant.name,
            activeSection: 'activation',
          }}
          lang={lang}
          hasMobileBottomNav={false}
        />
        {globalVerifiedPaymentOverlay}
        <Toast toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  // If the association has been disabled/suspended by the Super Admin, block regular user access while preserving all data!
  // (Unless the Super Admin is accessing the dashboard)
  if (currentTenant.status === 'inactive' && !isMasterAdminEnteringDashboard) {
    return (
      <div className="min-h-screen bg-slate-900 text-white" dir={dir}>
        <SuspendedAssociationScreen
          tenant={currentTenant}
          onBackToPortal={returnToDonations ? handleBackToDonations : handleBackToPortal}
          onOpenMasterAdmin={() => setIsMasterAdminAuthModalOpen(true)}
        />
        <CreateAssociationWizardModal
          isOpen={isCreateWizardOpen}
          onClose={() => setIsCreateWizardOpen(false)}
          onAssociationCreated={(newTenant) => {
            setIsCreateWizardOpen(false);
            applyAssociationDefaultLanguageIfAuto(newTenant.defaultLanguage, newTenant.country);
            switchTenant(newTenant.id, false, newTenant);
            addToast('info', `تم إنشاء منصة جمعيتك بحالة «في انتظار الدفع». يرجى تسديد مبلغ الاشتراك المطلوب لتفعيل منصتك، علماً أن تفعيلها سيتم بعد تأكيد الدفع وموافقة الإدارة العامة.`);
          }}
        />
        <MasterAdminAuthModal
          isOpen={isMasterAdminAuthModalOpen}
          onClose={() => setIsMasterAdminAuthModalOpen(false)}
          onSuccess={() => {
            setIsMasterAdminAuthModalOpen(false);
            setIsMasterAdminOpen(true);
          }}
          onShowToast={(msg, type) => addToast(type, msg)}
        />
        <SyomaxSmartAssistant
          context={{
            viewScope: 'association_public',
            userRole: 'visitor',
            tenantId: currentTenant.id,
            tenantName: currentTenant.name,
            activeSection: 'suspended',
          }}
          lang={lang}
          hasMobileBottomNav={false}
        />
        {globalVerifiedPaymentOverlay}
        <Toast toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  return (
    <div 
      className="min-h-screen flex flex-col transition-colors duration-300 pb-20 lg:pb-12 storefront-root"
      style={{
        backgroundColor: settings.themeColors?.backgroundColor || '#f8fafc',
        color: settings.themeColors?.textColor || '#334155',
      }}
    >
      {/* SaaS Multi-Tenant Top Banner */}
      <AssociationTopBanner
        currentTenant={currentTenant}
        lang={lang}
        onBackToPortal={handleBackToPortal}
        onSwitchTenant={switchTenant}
        onOpenCreateWizard={() => setIsCreateWizardOpen(true)}
        onOpenLoginModal={() => setIsAssociationLoginOpen(true)}
        returnToDonations={returnToDonations}
        onBackToDonations={handleBackToDonations}
        onOpenMasterAdmin={() => {
          setIsMasterAdminOpen(true);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        isMasterPlatformAdmin={
          !loggedInMember &&
          (currentAdminSession?.isMasterPlatformAdmin === true ||
            masterAdminSession?.isMaster === true ||
            masterAdminSession?.role === 'super_admin')
        }
        isMemberLoggedIn={
          Boolean(loggedInMember) &&
          !isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins) &&
          !isMasterAdminEnteringDashboard
        }
        onLogoutMember={handleMemberLogout}
      />

      {/* Return to Donations Bar when visited from donations section */}
      {returnToDonations && (
        <div 
          id="bar-return-to-donations"
          className="bg-emerald-800 text-white border-b border-emerald-700/80 px-4 sm:px-6 py-2 transition-all shadow-xs"
          dir={dir}
        >
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-emerald-700 text-emerald-200 flex-shrink-0 text-xs font-bold shadow-xs">
                <HeartHandshake className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-black text-white truncate">
                  {tr(`تتصفح الآن منصة: ${getLocalizedAssociationName(currentTenant, lang)}`)}
                </p>
                <p className="text-[10px] sm:text-[11px] text-emerald-200 hidden sm:block">
                  {tr('مشاريع التنمية والتبرع')}
                </p>
              </div>
            </div>
            <button
              id="btn-back-to-donations"
              onClick={handleBackToDonations}
              className="inline-flex items-center gap-1.5 sm:gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-white hover:bg-emerald-50 text-emerald-950 font-black text-xs sm:text-sm shadow-sm hover:shadow transition-all cursor-pointer active:scale-95 flex-shrink-0"
              title={tr('الرجوع إلى صفحة تبرع وشارك في مشاريع التنمية')}
            >
              <ArrowRight className="w-4 h-4 stroke-[2.5] text-emerald-800 ltr:rotate-180" />
              <span>{tr('رجوع')}</span>
              <span className="hidden md:inline text-xs font-bold text-emerald-700">
                {tr('(مشاريع التنمية والتبرع)')}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Top Navbar */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={handleSelectTab}
        role={role}
        onRequestAdmin={() => setIsAdminAuthOpen(true)}
        onLogoutAdmin={handleAdminLogout}
        currentAdminSession={currentAdminSession}
        lang={lang}
        setLang={setLang}
        settings={settings}
        currentBalance={canViewFinancialBalance ? currentBalance : 0}
        uiElements={uiElements}
        loggedInMember={loggedInMember}
        isBoardMember={isLoggedInBoardMember}
        canViewBalance={canViewFinancialBalance}
        onRequestMemberLogin={() => setIsMemberAuthOpen(true)}
        onRequestRegisterMember={() => setIsMemberRegistrationOpen(true)}
        onLogoutMember={handleMemberLogout}
        isMasterPlatformAdmin={isMasterAdminEnteringDashboard}
      />

      {/* Main Content Area */}
      <main className={`flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 ${activeTab !== 'admin' ? 'storefront-area' : ''}`} dir={dir}>
        {/* Clear Return to Main Platform Home Button in Certified Model (النموذج المعتمد) */}
        {(currentTenant.isTemplate || activeTenantId === MASTER_TEMPLATE_TENANT_ID) && activeTab !== 'admin' && (
          <div
            className="mb-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-3.5 sm:px-5 sm:py-3.5 rounded-2xl border border-amber-300/80 shadow-sm"
            dir={dir}
          >
            <div className="flex items-center gap-2.5">
              <span className="px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1.5 shrink-0">
                <span>{tr('النموذج المعتمد')}</span>
              </span>
              <span className="text-xs sm:text-sm font-black text-slate-800 truncate">
                {getLocalizedAssociationName(currentTenant, lang)}
              </span>
            </div>
            <button
              type="button"
              id="btn-return-to-main-platform-home"
              onClick={handleBackToPortal}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black text-xs sm:text-sm shadow-sm hover:shadow-md transition-all cursor-pointer active:scale-95"
              title={tr('الرجوع إلى الصفحة الرئيسية للمنصة')}
            >
              <ArrowRight className="w-4 h-4 shrink-0 ltr:rotate-180" />
              <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة')}</span>
            </button>
          </div>
        )}

        {activeTab === 'home' && (
          <HomeSection
            settings={settings}
            members={members}
            boardMembers={boardMembers}
            activities={activities.filter((a) => a.isActive !== false && (a as any).isActive !== 'false')}
            operations={operations}
            campaigns={campaigns}
            lang={lang}
            role={role}
            polls={polls}
            loggedInMember={loggedInMember}
            currentAdminSession={currentAdminSession}
            activeTenantId={activeTenantId}
            onRequestMemberLogin={() => setIsMemberAuthOpen(true)}
            onRequestRegisterMember={() => setIsMemberRegistrationOpen(true)}
            onVote={handleVote}
            setActiveTab={(tab) => {
              setSelectedActivityIdForView(null);
              setActiveTab(tab);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onSelectActivity={(activityId) => {
              setSelectedActivityIdForView(activityId);
              setActiveTab('activities');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenMediaModal={handleOpenMediaModal}
            onOpenReportModal={handleOpenOfficialFinancialReport}
            onOpenDonationModal={(campaign) => setDonationModalCampaign(campaign)}
            uiElements={uiElements}
            canViewBoardMembers={canAccessBoardMembers}
            highlightedCampaignId={highlightedCampaignId}
          />
        )}

        {activeTab === 'activities' && (
          !isUIElementVisible('featured_activities') ? (
            <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-4" dir={dir}>
              <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800">
                {tr('قسم «الأنشطة والأعمال الخيرية» متاح حصرياً للمنخرطين')}
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                {tr('تم تخصيص هذا القسم ليكون مرئياً ومتاحاً فقط للمنخرطين المسجلين في الجمعية. إذا كنت منخرطاً، يرجى تسجيل الدخول إلى حسابك لعرض هذا القسم فوراً.')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
                <button
                  onClick={() => setIsMemberAuthOpen(true)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>{tr('تسجيل الدخول كمنخرط')}</span>
                </button>
                <button
                  onClick={() => {
                    setActiveTab('home');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm transition-all cursor-pointer"
                >
                  {tr('العودة للواجهة الرئيسية')}
                </button>
              </div>
            </div>
          ) : (
            <ActivitiesSection
              activities={activities.filter((a) => a.isActive !== false && (a as any).isActive !== 'false')}
              role={role}
              lang={lang}
              settings={settings}
              uiElements={uiElements}
              loggedInMember={loggedInMember}
              initialSelectedActivityId={selectedActivityIdForView}
              canAdd={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canAdd').allowed : false}
              canEdit={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit').allowed : false}
              canDelete={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canDelete').allowed : false}
              onOpenAddActivity={() => {
                if (role === 'admin' && !checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canAdd').allowed) return;
                setEditingActivity(null);
                setIsAddActivityOpen(true);
              }}
              onEditActivity={(act) => {
                if (role === 'admin' && !checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit').allowed) return;
                setEditingActivity(act);
                setIsAddActivityOpen(true);
              }}
              onDeleteActivity={handleDeleteActivity}
              onOpenMediaModal={handleOpenMediaModal}
              onBackToHome={() => {
                setSelectedActivityIdForView(null);
                setActiveTab('home');
              }}
            />
          )
        )}

        {activeTab === 'members' && (
          !isUIElementVisible('gateway_members') ? (
            (() => {
              const membersGatewayEl = uiElements.find((e) => e.id === 'gateway_members');
              const isGloballyHidden = !membersGatewayEl || membersGatewayEl.enabled === false;
              return isGloballyHidden ? (
                <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-4" dir={dir}>
                  <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-500 border border-slate-200 flex items-center justify-center mx-auto shadow-sm">
                    <ShieldCheck className="w-8 h-8" />
                  </div>
                  <h3 className="text-xl font-bold text-slate-800">
                    {tr('قسم «بوابة سجل المنخرطين والمشتركين» مخفي حالياً')}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {tr('تم إخفاء هذا القسم بصرياً من واجهة المنصة مع الحفاظ الكامل على جميع البيانات والسجلات وإمكانيات الإدارة.')}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
                    <button
                      onClick={() => {
                        setActiveTab('home');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm cursor-pointer"
                    >
                      {tr('العودة للواجهة الرئيسية')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-4" dir={dir}>
                  <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
                    <ShieldCheck className="w-8 h-8" />
                  </div>
                  <h3 className="text-xl font-bold text-slate-800">
                    {tr('قسم «سجل المنخرطين والمشتركين» متاح حصرياً للمنخرطين')}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {tr('تم تخصيص هذا القسم ليكون مرئياً ومتاحاً فقط للمنخرطين المسجلين في الجمعية. إذا كنت منخرطاً، يرجى تسجيل الدخول إلى حسابك لعرض هذا القسم فوراً.')}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
                    <button
                      onClick={() => setIsMemberAuthOpen(true)}
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                    >
                      <UserCheck className="w-4 h-4" />
                      <span>{tr('تسجيل الدخول كمنخرط')}</span>
                    </button>
                    <button
                      onClick={() => {
                        setActiveTab('home');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm transition-all cursor-pointer"
                    >
                      {tr('العودة للواجهة الرئيسية')}
                    </button>
                  </div>
                </div>
              );
            })()
          ) : (
            <MembersSection
              members={members}
              boardMembers={boardMembers}
              settings={settings}
              contributions={contributions}
              role={role}
              lang={lang}
              uiElements={uiElements}
              loggedInMember={loggedInMember}
              canAdd={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canAdd').allowed : false}
              canEdit={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canEdit').allowed : false}
              canDelete={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canDelete').allowed : false}
              onRequestMemberLogin={() => setIsMemberAuthOpen(true)}
              onRequestRegisterMember={() => setIsMemberRegistrationOpen(true)}
              onOpenAddMember={() => {
                if (role === 'admin' && !checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canAdd').allowed) return;
                setEditingMember(null);
                setIsMemberFormOpen(true);
              }}
              onEditMember={(m) => {
                if (role === 'admin' && !checkAdminPermission(currentAdminSession, subAdmins, 'members', 'canEdit').allowed) return;
                setEditingMember(m);
                setIsMemberFormOpen(true);
              }}
              onDeleteMember={handleDeleteMember}
              onToggleMemberStatus={handleToggleMemberStatus}
              onPrintMemberCard={(m) => setReceiptModalData({ type: 'member_card', member: m })}
              onNavigateToBoardMembers={() => setActiveTab('board-members')}
              onBackToHome={() => setActiveTab('home')}
            />
          )
        )}

        {activeTab === 'board-members' && (
          !canAccessBoardMembers ? (
            <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-5" dir={dir}>
              <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800">
                {tr('قسم «أعضاء مكتب الجمعية» متاح حصرياً للمنخرطين')}
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                {tr('هذا القسم متاح فقط للمنخرطين في الجمعية. يرجى الانخراط في الجمعية لكي تتمكن من الاطلاع على أعضاء مكتب الجمعية.')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  onClick={() => setIsMemberRegistrationOpen(true)}
                  className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                  style={{ backgroundColor: settings.themeColors?.buttonColor || settings.themeColors?.primaryColor || '#059669' }}
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{tr('انخرط الآن')}</span>
                </button>
                <button
                  onClick={() => setIsMemberAuthOpen(true)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-sm transition-all flex items-center gap-2 cursor-pointer"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>{tr('تسجيل الدخول كمنخرط')}</span>
                </button>
                <button
                  onClick={() => {
                    setActiveTab('home');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm transition-all cursor-pointer"
                >
                  {tr('العودة للواجهة الرئيسية')}
                </button>
              </div>
            </div>
          ) : (
            <BoardMembersPage
              boardMembers={boardMembers}
              members={members}
              settings={settings}
              lang={lang}
              role={role}
              canViewBoardMembers={canAccessBoardMembers}
              onRequestRegister={() => setIsMemberRegistrationOpen(true)}
              onRequestLogin={() => setIsMemberAuthOpen(true)}
              onBack={() => setActiveTab('home')}
            />
          )
        )}

        {activeTab === 'ledger' && (
          !isUIElementVisible('gateway_ledger') ? (
            <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-4" dir={dir}>
              <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800">
                {tr('قسم «سجل الشفافية المباشر» مخفي حالياً')}
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                {tr('تم إخفاء هذا القسم بصرياً من واجهة المنصة مع الحفاظ الكامل على جميع البيانات والسجلات وإمكانيات الإدارة.')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
                <button
                  onClick={() => {
                    setActiveTab('home');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm cursor-pointer"
                >
                  {tr('العودة للواجهة الرئيسية')}
                </button>
              </div>
            </div>
          ) : !canAccessLedger ? (
            <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-12 shadow-sm space-y-4" dir={dir}>
              <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800">
                {tr('سجل الشفافية والحكامة المالية المباشرة متاح حصرياً للمنخرطين')}
              </h3>
              <p className="text-base text-slate-700 leading-relaxed font-medium">
                {tr('هذا السجل المالي مخصص لمنخرطي الجمعية فقط. يرجى التسجيل كمنخرط لتتمكن من الدخول والاطلاع على سجل الشفافية والحكامة المالية.')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
                <button
                  onClick={() => setIsMemberAuthOpen(true)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>{tr('تسجيل الدخول كمنخرط')}</span>
                </button>
                <button
                  onClick={() => setIsMemberRegistrationOpen(true)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-sm transition-all flex items-center gap-2 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{tr('التسجيل كمنخرط')}</span>
                </button>
                <button
                  onClick={() => {
                    setActiveTab('home');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm transition-all cursor-pointer"
                >
                  {tr('العودة للواجهة الرئيسية')}
                </button>
              </div>
            </div>
          ) : (
            <ExpensesLedger
              operations={
                canViewFinancialBalance
                  ? processedOperations
                  : processedOperations.map((op) => {
                      const { balanceAfter: _omitted, ...safeOp } = op as any;
                      return safeOp as FinancialOperation;
                    })
              }
              contributions={contributions}
              campaignContributions={campaignContributions}
              contributionTypes={contributionTypes}
              campaigns={campaigns}
              unifiedFinancials={
                canViewFinancialBalance
                  ? unifiedFinancials
                  : {
                      ...unifiedFinancials,
                      currentBalance: 0,
                      processedOperations: unifiedFinancials.processedOperations.map((op) => {
                        const { balanceAfter: _omitted, ...safeOp } = op as any;
                        return safeOp as FinancialOperation;
                      }),
                    }
              }
              role={role}
              lang={lang}
              tenantId={activeTenantId}
              tenantName={currentTenant.name}
              currency={assocCurrLabel}
              settings={settings}
              loggedInMember={loggedInMember}
              isBoardMember={isLoggedInBoardMember}
              canViewBalance={canViewFinancialBalance}
              canAdd={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canAdd').allowed : false}
              canEdit={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canEdit').allowed : false}
              canDelete={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canDelete').allowed : false}
              canPrintReport={canPrintOfficialReport}
              onOpenAddOperation={() => {
                if (role === 'admin' && !checkAdminPermission(currentAdminSession, subAdmins, 'operations', 'canAdd').allowed) return;
                setIsAddOperationOpen(true);
              }}
              onOpenReceiptModal={(op) => setReceiptModalData({ type: 'operation_receipt', operation: op })}
              onOpenContributionReceipt={(c) => {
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
                  title: `${c.typeNameAr}: ${c.donorName}`,
                  description: c.campaignTitle
                    ? `مساهمة موجهة لصالح: ${c.campaignTitle}${c.notes ? ` • ${c.notes}` : ''}`
                    : c.notes ||
                      (isPaidComp
                        ? 'مساهمة مالية مدفوعة فعلياً ومعتمدة وموثقة بالجمعية'
                        : isUnpaid
                        ? 'لم يتم الدفع — غير محتسب في رصيد المساهمات المعتمدة'
                        : isRejected
                        ? 'مساهمة ملغاة — مستبعدة من الرصيد'
                        : 'مساهمة في انتظار الدفع أو التحقق — غير محتسبة في الرصيد'),
                  amount: c.amount,
                  date: c.date,
                  memberId: c.id,
                  memberName: c.donorName,
                  addedBy: 'إدارة وأمانة مال الجمعية',
                  createdAt: c.createdAt,
                  tenantId: c.tenantId,
                  associationId: c.tenantId,
                  status: resolvedOpStatus,
                  isPaid: isPaidComp,
                  paymentStatus: isPaidComp ? 'paid' : resolvedOpStatus,
                  isNegative: isUnpaid || isRejected,
                  amountSign: isUnpaid || isRejected ? '-' : '+',
                };
                setReceiptModalData({ type: 'operation_receipt', operation: syntheticOp });
              }}
              onOpenMediaModal={handleOpenMediaModal}
              onExportCSV={() => exportOperationsCSV(operations, assocCurrLabel, false, lang)}
              onPrintReport={handleOpenOfficialFinancialReport}
              onDeleteOperation={role === 'admin' ? handleDeleteOperation : undefined}
              onBackToHome={() => setActiveTab('home')}
              onRefreshLiveRecords={handleRefreshTransparencyRecords}
            />
          )
        )}

        {activeTab === 'my-account' && loggedInMember && (
          <MyAccountSection
            member={loggedInMember}
            allOperations={operations}
            contributions={contributions}
            settings={settings}
            onAddContribution={handleAddContribution}
            polls={polls}
            lang={lang}
            onUpdateProfile={handleUpdateMemberProfile}
            onChangePassword={handleChangeMemberPassword}
            onLogout={handleMemberLogout}
            onPrintMemberCard={(member) => setReceiptModalData({ type: 'member_card', member })}
            onVote={handleVote}
            setActiveTab={handleSelectTab}
          />
        )}

        {activeTab === 'admin' &&
          !loggedInMember &&
          isValidAdminSessionForTenant(currentAdminSession, role, activeTenantId, subAdmins) &&
          (currentTenant.status === 'active' || isMasterAdminEnteringDashboard) && (
          <AdminPanel
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            memberCardSettings={memberCardSettings}
            onUpdateMemberCardSettings={handleUpdateMemberCardSettings}
            registrationFields={registrationFields}
            onUpdateRegistrationFields={handleUpdateRegistrationFields}
            uiElements={uiElements}
            onUpdateUIElements={handleUpdateUIElements}
            polls={polls}
            onUpdatePolls={handleUpdatePolls}
            boardMembers={boardMembers}
            onUpdateBoardMembers={handleUpdateBoardMembers}
            contributions={contributions}
            onAddContribution={handleAddContribution}
            onUpdateContributionStatus={handleUpdateContributionStatus}
            onDeleteContribution={handleDeleteContribution}
            auditLogs={auditLogs}
            members={members}
            operations={operations}
            activities={activities}
            campaigns={campaigns}
            onUpdateCampaigns={handleUpdateCampaigns}
            onDeleteCampaign={handleDeleteCampaign}
            campaignContributions={campaignContributions}
            onUpdateCampaignContributions={handleUpdateCampaignContributions}
            contributionTypes={contributionTypes}
            onUpdateContributionTypes={handleUpdateContributionTypes}
            activeTenantId={activeTenantId}
            addToast={addToast}
            lang={lang}
            onOpenAddMember={() => {
              setEditingMember(null);
              setIsMemberFormOpen(true);
            }}
            onEditMember={(member) => {
              setEditingMember(member);
              setIsMemberFormOpen(true);
            }}
            onDeleteMember={(id) => handleDeleteMember(id, true)}
            onToggleMemberStatus={handleToggleMemberStatus}
            onPrintMemberCard={(member) => setReceiptModalData({ type: 'member_card', member })}
            onPrintContributionReceipt={(contribution) => {
              const contribState = resolveActualPaymentState(contribution as any);
              const isPaidComp = contribState === 'completed';
              const isNeg = contribState === 'unpaid' || contribState === 'rejected';
              const matchedOp = operations.find((o) => o.id === contribution.financialOperationId);
              const op: FinancialOperation = matchedOp
                ? {
                    ...matchedOp,
                    status: matchedOp.status || contribState,
                    isPaid: matchedOp.isPaid !== undefined ? matchedOp.isPaid : isPaidComp,
                    paymentStatus: matchedOp.paymentStatus || (isPaidComp ? 'paid' : contribState),
                    isNegative: matchedOp.isNegative !== undefined ? matchedOp.isNegative : isNeg,
                    amountSign: matchedOp.amountSign || (isNeg ? '-' : '+'),
                  }
                : {
                    id: contribution.financialOperationId || `op-${contribution.id}`,
                    code: `OP-${contribution.id.slice(-6)}`,
                    type: 'income' as const,
                    category: contribution.category as any,
                    title: `مساهمة: ${contribution.memberName}`,
                    description: `مساهمة ${contribution.category === 'donation' ? 'تبرع' : 'انخراط'} (${contribState === 'pending' ? 'قيد المراجعة' : contribState === 'completed' ? 'مكتملة وموثقة' : contribState === 'unpaid' ? 'لم يتم الدفع' : 'مرفوضة'})${contribution.notes ? ` - ${contribution.notes}` : ''}`,
                    amount: contribution.amount,
                    date: contribution.date,
                    addedBy: contribution.memberName,
                    createdAt: contribution.createdAt,
                    tenantId: contribution.tenantId,
                    associationId: contribution.associationId,
                    status: contribState,
                    isPaid: isPaidComp,
                    paymentStatus: isPaidComp ? 'paid' : contribState,
                    isNegative: isNeg,
                    amountSign: isNeg ? '-' : '+',
                  };
              setReceiptModalData({ type: 'operation_receipt', operation: op });
            }}
            onOpenAddOperation={() => setIsAddOperationOpen(true)}
            onSaveOperation={handleSaveOperation}
            onDeleteOperation={handleDeleteOperation}
            totalIncomes={totalIncomes}
            totalExpenses={totalExpenses}
            currentBalance={currentBalance}
            unifiedFinancials={unifiedFinancials}
            onOpenAddActivity={() => {
              setEditingActivity(null);
              setIsAddActivityOpen(true);
            }}
            onEditActivity={(act) => {
              setEditingActivity(act);
              setIsAddActivityOpen(true);
            }}
            onDeleteActivity={handleDeleteActivity}
            onToggleActivityStatus={handleToggleActivityStatus}
            onAddGalleryImages={handleAddActivityGalleryImages}
            onDeleteGalleryImage={handleDeleteActivityGalleryImage}
            onDeleteAllGalleryImages={handleDeleteAllActivityGalleryImages}
            onOpenMediaModal={(media) => setMediaModalData(media)}
            onExportBackup={exportBackupJSON}
            onResetDefaults={handleResetDefaults}
            onImportBackup={handleImportBackup}
            subAdmins={subAdmins}
            onUpdateSubAdmins={handleUpdateSubAdmins}
            currentAdminSession={currentAdminSession}
            isMasterTemplate={!activeTenantId || activeTenantId === MASTER_TEMPLATE_TENANT_ID || activeTenantId === 'portal'}
            onPublishReferenceActivities={handlePublishReferenceActivities}
            onSyncReferenceActivities={handleSyncReferenceActivities}
            onLogAudit={(action, desc) => {
              const perfBy = currentAdminSession?.fullName || settings.name || 'إدارة الجمعية';
              const admType = currentAdminSession?.type;
              const admPhone = currentAdminSession?.phone;
              const updated = addAuditLog(action, 'field', desc, perfBy, admType, admPhone);
              setAuditLogs(updated);
            }}
            onBackToMasterAdmin={() => {
              setIsMasterAdminOpen(true);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onLogoutAdmin={() => handleAdminLogout(true)}
          />
        )}

        {activeTab === 'my-account' && !loggedInMember && (
          <div className="max-w-md mx-auto my-12 p-8 bg-white rounded-3xl border border-slate-200 shadow-xl text-center">
            <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 flex items-center justify-center mx-auto mb-4">
              <Users className="w-8 h-8" />
            </div>
            <h2 className="text-xl font-black text-slate-900 mb-2">{tr('فضاء المنخرطين')}</h2>
            <p className="text-sm text-slate-600 mb-6 leading-relaxed">
              {tr('هذا الفضاء مخصص لمنخرطي الجمعية. يرجى تسجيل الدخول أو تقديم طلب انخراط جديد للوصول إلى حسابك.')}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={() => setIsMemberAuthOpen(true)}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md transition-all cursor-pointer"
              >
                {tr('تسجيل الدخول كمنخرط')}
              </button>
              <button
                onClick={() => setIsMemberRegistrationOpen(true)}
                className="px-5 py-2.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 font-bold text-sm transition-all cursor-pointer"
              >
                {tr('طلب انخراط جديد')}
              </button>
              <button
                onClick={() => setActiveTab('home')}
                className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm transition-all cursor-pointer"
              >
                {tr('الرئيسية')}
              </button>
            </div>
          </div>
        )}

        {activeTab === 'admin' && !loggedInMember && role !== 'admin' && !isMasterAdminEnteringDashboard && (
          <div className="max-w-md mx-auto my-12 p-8 bg-white rounded-3xl border border-slate-200 shadow-xl text-center">
            <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-600 flex items-center justify-center mx-auto mb-4">
              <ShieldCheck className="w-8 h-8" />
            </div>
            <h2 className="text-xl font-black text-slate-900 mb-2">{tr('لوحة التحكم الإدارية')}</h2>
            <p className="text-sm text-slate-600 mb-6 leading-relaxed">
              {tr('هذا القسم مخصص لإدارة الجمعية ومجلس الإدارة. يرجى تسجيل الدخول للوصول إلى لوحة التحكم.')}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={() => setIsAdminAuthOpen(true)}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md transition-all cursor-pointer"
              >
                {tr('تسجيل الدخول كمسؤول')}
              </button>
              <button
                onClick={() => setActiveTab('home')}
                className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm transition-all cursor-pointer"
              >
                {tr('العودة للرئيسية')}
              </button>
            </div>
          </div>
        )}

        {!['home', 'activities', 'members', 'board-members', 'ledger', 'my-account', 'admin'].includes(activeTab) && (
          <HomeSection
            settings={settings}
            members={members}
            boardMembers={boardMembers}
            activities={activities}
            operations={operations}
            campaigns={campaigns}
            lang={lang}
            role={role}
            polls={polls}
            loggedInMember={loggedInMember}
            currentAdminSession={currentAdminSession}
            activeTenantId={activeTenantId}
            onRequestMemberLogin={() => setIsMemberAuthOpen(true)}
            onRequestRegisterMember={() => setIsMemberRegistrationOpen(true)}
            onVote={handleVote}
            setActiveTab={(tab) => {
              setSelectedActivityIdForView(null);
              setActiveTab(tab);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onSelectActivity={(activityId) => {
              setSelectedActivityIdForView(activityId);
              setActiveTab('activities');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenMediaModal={handleOpenMediaModal}
            onOpenReportModal={handleOpenOfficialFinancialReport}
            onOpenDonationModal={(campaign) => setDonationModalCampaign(campaign)}
            uiElements={uiElements}
            canViewBoardMembers={canAccessBoardMembers}
          />
        )}
      </main>

      {/* Global Footer & Bottom Access Section */}
      <footer 
        className="text-slate-300 border-t border-slate-800/80 pt-10 pb-20 lg:pb-10 mt-12 transition-colors duration-300"
        dir={dir}
        style={{
          backgroundColor: settings.themeColors?.secondaryColor || '#0f172a',
        }}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            {/* Col 1: Association Brand */}
            <div className="space-y-3 md:col-span-2">
              <div className="flex items-center gap-3">
                {settings.logoUrl ? (
                  <div className="w-10 h-10 rounded-xl bg-white p-1 flex items-center justify-center shadow-md overflow-hidden flex-shrink-0">
                    <img src={settings.logoUrl} alt={getLocalizedAssociationName(settings, lang)} className="w-full h-full object-contain" />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 flex items-center justify-center text-white font-black text-lg shadow-md flex-shrink-0">
                    {(getLocalizedAssociationName(settings, lang) || 'S').charAt(0)}
                  </div>
                )}
                <div>
                  <h3 className="font-bold text-white text-base">
                    {getLocalizedAssociationName(settings, lang)}
                  </h3>
                  <p className="text-xs text-emerald-400 font-medium">{tr('منصة الحكامة والشفافية الرقمية')}</p>
                </div>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed max-w-md">
                {getLocalizedAssociationTagline(settings, lang)}.{' '}
                {tr('نلتزم بنشر كافة التفاصيل المالية وسجلات المنخرطين والأعمال الخيرية لضمان الشفافية المطلقة.')}
              </p>
            </div>

            {/* Col 2: Direct Gateways to Ledgers (القسم السفلي للسجلات) */}
            {isUIElementVisible('footer_quick_links') && (
              <div className="space-y-3">
                <h4 className="font-bold text-white text-sm">{tr('السجلات والحسابات (القسم السفلي)')}</h4>
                <ul className="space-y-2 text-xs">
                  <li>
                    <button
                      onClick={() => {
                        setActiveTab('ledger');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="text-slate-400 hover:text-emerald-400 transition-colors flex items-center gap-1.5"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                      <span>{tr('سجل الشفافية المباشر')}</span>
                    </button>
                  </li>
                  {isUIElementVisible('gateway_members') && (
                    <li>
                      <button
                        onClick={() => {
                          setActiveTab('members');
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="text-slate-400 hover:text-emerald-400 transition-colors flex items-center gap-1.5"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-500"></span>
                        <span>{tr('سجل المنخرطين والمشتركين')}</span>
                      </button>
                    </li>
                  )}
                  <li>
                    <button
                      onClick={() => {
                        setActiveTab('activities');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="text-slate-400 hover:text-emerald-400 transition-colors flex items-center gap-1.5"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-500"></span>
                      <span>{tr('الأعمال والأنشطة الميدانية')}</span>
                    </button>
                  </li>
                </ul>
              </div>
            )}

            {/* Col 3: Bank & Contact */}
            {isUIElementVisible('footer_contact_info') && (
              <div className="space-y-3 text-xs">
                <h4 className="font-bold text-white text-sm">{tr('بيانات التواصل والبنك')}</h4>
                {isUIElementVisible('bank_rib_card') && (() => {
                  const effectiveFooterBank = resolveEffectiveBankSettings(settings);
                  return (
                    <div className="p-3 rounded-xl bg-slate-800/80 border border-slate-700/60 space-y-2">
                      <div>
                        <span className="text-slate-400 block text-[11px]">{tr('رقم الحساب البنكي (RIB):')}</span>
                        <span className="font-mono text-emerald-400 font-bold block text-xs break-all" dir="ltr">
                          {effectiveFooterBank.ribBank}
                        </span>
                      </div>
                      <div className="pt-1.5 border-t border-slate-700/60">
                        <span className="text-slate-400 block text-[11px]">{tr('رقم الحساب البنكي الدولي (IBAN):')}</span>
                        <span className={`font-mono font-bold block text-xs break-all ${effectiveFooterBank.ibanBank ? 'text-emerald-300' : 'text-slate-400 font-sans font-normal'}`} dir={effectiveFooterBank.ibanBank ? 'ltr' : undefined}>
                          {effectiveFooterBank.ibanBank || tr('غير مسجل حالياً')}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 block">{effectiveFooterBank.bankName}</span>
                    </div>
                  );
                })()}
                <p className="text-slate-400 text-[11px] leading-relaxed">
                  {tr('الهاتف:')} {settings.phone}{' '}
                  {settings.whatsapp && settings.whatsapp !== settings.phone ? `| ${tr('واتساب')}: ${settings.whatsapp} ` : ''}
                  | {tr('المقر:')}{' '}
                  {getLocalizedCityName(settings.city || settings.address, settings.country, lang) || getLocalizedCountryName(settings.country, lang)}
                </p>
              </div>
            )}
          </div>

          <div className="pt-6 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
            <p>
              © {new Date().getFullYear()} {getLocalizedAssociationName(settings, lang) || tr('الجمعية')}.{' '}
              {tr('جميع الحقوق محفوظة.')}
            </p>
            <div className="flex items-center gap-4 text-[11px]">
              <span className="text-emerald-400 font-medium">{tr('نظام شفافية ومسؤولية معتمد')}</span>
            </div>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Bar for iOS & Android feel */}
      <BottomNav
        activeTab={activeTab}
        setActiveTab={handleSelectTab}
        role={role}
        lang={lang}
        uiElements={uiElements}
        loggedInMember={loggedInMember}
        onRequestMemberLogin={() => setIsMemberAuthOpen(true)}
        onRequestRegisterMember={() => setIsMemberRegistrationOpen(true)}
        settings={settings}
        isMasterPlatformAdmin={isMasterAdminEnteringDashboard}
      />

      {/* Member Authentication & Login Modal */}
      {isMemberAuthOpen && activeTenantId !== 'portal' && (
        <Suspense fallback={null}>
          <MemberAuthModal
            isOpen={isMemberAuthOpen && activeTenantId !== 'portal'}
            onClose={() => setIsMemberAuthOpen(false)}
            onLoginSuccess={handleMemberLogin}
            members={members}
            lang={lang}
            activeTenantId={activeTenantId}
            onOpenRegisterModal={() => setIsMemberRegistrationOpen(true)}
          />
        </Suspense>
      )}

      {/* Member Registration Modal (تسجيل منخرط جديد) */}
      {isMemberRegistrationOpen && (
        <Suspense fallback={null}>
          <MemberRegistrationModal
            isOpen={isMemberRegistrationOpen}
            onClose={() => setIsMemberRegistrationOpen(false)}
            onRegisterSuccess={handleMemberRegistrationSuccess}
            members={members}
            lang={lang}
            registrationFields={registrationFields}
            associationName={currentTenant.name}
            settings={settings}
            onOpenLoginModal={() => setIsMemberAuthOpen(true)}
          />
        </Suspense>
      )}

      {/* Admin Authentication PIN / Sub-Admin Modal */}
      {isAdminAuthOpen && (
        <Suspense fallback={null}>
          <AdminAuthModal
            isOpen={isAdminAuthOpen}
            onClose={() => setIsAdminAuthOpen(false)}
            subAdmins={subAdmins}
            activeTenantId={!activeTenantId || activeTenantId === 'portal' ? (currentTenant?.id || 'tenant_nour') : activeTenantId}
            onSuccess={(session) => {
              const effectiveTenantId =
                !activeTenantId || activeTenantId === 'portal'
                  ? currentTenant?.id || 'tenant_nour'
                  : activeTenantId;
              setLoggedInMember(null);
              clearLoggedInMemberId(effectiveTenantId);
              setRole('admin');
              saveData(KEYS.ROLE, 'admin');
              const isSecondary = session?.type === 'sub_admin' || session?.role === 'secondary_admin';
              const adminSess: CurrentAdminSession = session
                ? {
                    ...session,
                    type: isSecondary ? 'sub_admin' : 'super_admin',
                    role: isSecondary ? 'secondary_admin' : 'main_admin',
                    tenantId: session.tenantId || effectiveTenantId,
                  }
                : {
                    type: 'super_admin',
                    role: 'main_admin',
                    fullName: 'الأدمن الرئيسي (Super Admin)',
                    tenantId: effectiveTenantId,
                  };

              if (isSecondary && (adminSess.id || adminSess.subAdmin)) {
                const currentStored = getStoredSubAdmins(effectiveTenantId);
                const baseList = currentStored.length >= subAdmins.length ? currentStored : subAdmins;
                const hasMatch = baseList.some((a) => a.id === adminSess.id);
                const updatedAdmins = hasMatch
                  ? baseList.map((a) =>
                      a.id === adminSess.id
                        ? { ...a, ...(adminSess.subAdmin || {}), lastLoginAt: new Date().toISOString() }
                        : a
                    )
                  : adminSess.subAdmin
                    ? [{ ...adminSess.subAdmin, lastLoginAt: new Date().toISOString() }, ...baseList]
                    : baseList;
                setSubAdmins(updatedAdmins);
                saveSubAdmins(updatedAdmins, false, effectiveTenantId);
              }

              setCurrentAdminSession(adminSess);
              saveCurrentAdminSession(adminSess, effectiveTenantId);
              saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, adminSess, effectiveTenantId);
              setIsAdminAuthOpen(false);
              setActiveTab('admin');

              const updatedLogs = addAuditLog(
                'login',
                'auth',
                `تسجيل الدخول إلى لوحة التحكم الإدارية: ${adminSess.fullName} (${isSecondary ? 'أدمن من الدرجة الثانية' : 'الأدمن الرئيسي'})`,
                adminSess.fullName,
                adminSess.type,
                adminSess.phone
              );
              setAuditLogs(updatedLogs);

              if (isSecondary) {
                addToast('success', `مرحبًا بك يا ${adminSess.fullName}! تم تسجيل الدخول كأدمن من الدرجة الثانية.`);
              } else {
                addToast('success', 'مرحبًا بك! تم تسجيل الدخول كأدمن رئيسي (Super Admin) بصلاحيات كاملة.');
              }
            }}
            adminPin={settings.adminPin}
            lang={lang}
          />
        </Suspense>
      )}

      {/* Add / Record Operation Modal */}
      {isAddOperationOpen && (
        <Suspense fallback={null}>
          <AddOperationModal
            isOpen={isAddOperationOpen}
            onClose={() => setIsAddOperationOpen(false)}
            onSave={handleSaveOperation}
            members={members}
            lang={lang}
            settings={settings}
          />
        </Suspense>
      )}

      {/* Add / Edit Activity Modal */}
      {isAddActivityOpen && (
        <Suspense fallback={null}>
          <AddActivityModal
            isOpen={isAddActivityOpen}
            onClose={() => {
              setIsAddActivityOpen(false);
              setEditingActivity(null);
            }}
            onSave={handleSaveActivity}
            editingActivity={editingActivity}
            lang={lang}
            settings={settings}
            canEdit={role === 'admin' ? checkAdminPermission(currentAdminSession, subAdmins, 'activities', 'canEdit').allowed : false}
            currentAdminSession={currentAdminSession}
            activeTenantId={(!activeTenantId || activeTenantId === 'portal') ? MASTER_TEMPLATE_TENANT_ID : activeTenantId}
            onAddGalleryImages={handleAddActivityGalleryImages}
            onDeleteGalleryImage={handleDeleteActivityGalleryImage}
            onDeleteAllGalleryImages={handleDeleteAllActivityGalleryImages}
          />
        </Suspense>
      )}

      {/* Add / Edit Member Modal (Admin Panel) */}
      {isMemberFormOpen && (
        <Suspense fallback={null}>
          <MemberFormModal
            isOpen={isMemberFormOpen}
            onClose={() => {
              setIsMemberFormOpen(false);
              setEditingMember(null);
            }}
            onSave={handleSaveMember}
            editingMember={editingMember}
            existingMembersCount={members.length}
            members={members}
            lang={lang}
            registrationFields={registrationFields}
            associationName={currentTenant.name}
            settings={settings}
          />
        </Suspense>
      )}

      {/* Media & Proof Document Viewer Modal */}
      {mediaModalData && (
        <Suspense fallback={null}>
          <MediaViewerModal
            isOpen={Boolean(mediaModalData)}
            onClose={() => setMediaModalData(null)}
            title={mediaModalData.title}
            mediaUrl={mediaModalData.url}
            type={mediaModalData.type}
            description={mediaModalData.description}
            lang={lang}
          />
        </Suspense>
      )}

      {/* Printable Receipt & Financial Statement Modal */}
      {receiptModalData && (receiptModalData.type !== 'financial_statement' || canPrintOfficialReport) && (
        <Suspense fallback={null}>
          <ReceiptModal
            isOpen={Boolean(receiptModalData)}
            onClose={() => setReceiptModalData(null)}
            type={receiptModalData.type}
            member={receiptModalData.member}
            operation={
              receiptModalData.operation && !canViewFinancialBalance
                ? (() => {
                    const { balanceAfter: _omitted, ...safeOp } = receiptModalData.operation as any;
                    return safeOp as FinancialOperation;
                  })()
                : receiptModalData.operation
            }
            operations={
              canViewFinancialBalance
                ? operations
                : operations.map((op) => {
                    const { balanceAfter: _omitted, ...safeOp } = op as any;
                    return safeOp as FinancialOperation;
                  })
            }
            members={members}
            contributions={contributions}
            settings={settings}
            cardSettings={memberCardSettings}
            lang={lang}
            canViewBalance={canViewFinancialBalance}
            canPrintFinancialStatement={canPrintOfficialReport}
            unifiedFinancials={
              canViewFinancialBalance
                ? unifiedFinancials
                : {
                    ...unifiedFinancials,
                    currentBalance: 0,
                    processedOperations: unifiedFinancials.processedOperations.map((op) => {
                      const { balanceAfter: _omitted, ...safeOp } = op as any;
                      return safeOp as FinancialOperation;
                    }),
                  }
            }
          />
        </Suspense>
      )}

      {/* Campaign Donation Modal */}
      {donationModalCampaign && (
        <Suspense fallback={null}>
          <CampaignDonationModal
            isOpen={Boolean(donationModalCampaign)}
            onClose={() => setDonationModalCampaign(null)}
            campaign={donationModalCampaign}
            contributionTypes={
              donationModalCampaign.tenantId && donationModalCampaign.tenantId !== activeTenantId
                ? getStoredContributionTypes(donationModalCampaign.tenantId)
                : contributionTypes
            }
            presetAmounts={getStoredDonationPresets(donationModalCampaign.tenantId || activeTenantId)}
            settings={
              donationModalCampaign.tenantId && donationModalCampaign.tenantId !== activeTenantId
                ? getStoredSettings(donationModalCampaign.tenantId)
                : settings
            }
            associationId={
              donationModalCampaign.tenantId ||
              donationModalCampaign.associationId ||
              (activeTenantId !== 'portal' ? activeTenantId : 'tenant_nour')
            }
            addToast={addToast}
            onDonationSuccess={(newContrib, updatedCamp, targetTenant) => {
              handleDonationCompleted(newContrib, updatedCamp, targetTenant);
            }}
          />
        </Suspense>
      )}

      {/* Create New Association Wizard Modal */}
      {isCreateWizardOpen && (
        <Suspense fallback={null}>
          <CreateAssociationWizardModal
            isOpen={isCreateWizardOpen}
            onClose={() => setIsCreateWizardOpen(false)}
            onAssociationCreated={(newTenant) => {
              setIsCreateWizardOpen(false);
              applyAssociationDefaultLanguageIfAuto(newTenant.defaultLanguage, newTenant.country);
              switchTenant(newTenant.id, false, newTenant);
              addToast('info', `تم إنشاء منصة «${newTenant.name}» بحالة «في انتظار الدفع». يرجى تسديد مبلغ الاشتراك المطلوب لتفعيل المنصة بعد التحقق وموافقة الإدارة العامة.`);
            }}
          />
        </Suspense>
      )}

      {/* Association Owner / Admin Login Modal */}
      {isAssociationLoginOpen && (
        <Suspense fallback={null}>
          <AssociationLoginModal
            isOpen={isAssociationLoginOpen}
            onClose={() => setIsAssociationLoginOpen(false)}
            onLoginSuccess={handleAssociationLoginSuccess}
            onOpenCreateWizard={() => {
              setIsAssociationLoginOpen(false);
              setIsCreateWizardOpen(true);
            }}
            onShowToast={(msg, type) => addToast(type, msg)}
          />
        </Suspense>
      )}

      {/* Master Admin Auth Modal */}
      {isMasterAdminAuthModalOpen && (
        <Suspense fallback={null}>
          <MasterAdminAuthModal
            isOpen={isMasterAdminAuthModalOpen}
            onClose={() => setIsMasterAdminAuthModalOpen(false)}
            onSuccess={() => {
              setIsMasterAdminAuthModalOpen(false);
              setIsMasterAdminOpen(true);
            }}
            onShowToast={(msg, type) => addToast(type, msg)}
          />
        </Suspense>
      )}

      {/* Official SYOMAX Smart Assistant Floating Widget */}
      <SafeBoundary silent label="SyomaxSmartAssistant">
        <Suspense fallback={null}>
          <SyomaxSmartAssistant
            context={{
              viewScope: activeTab === 'admin' ? 'association_dashboard' : 'association_public',
              userRole:
                hasValidAssociationAdminSession || isMasterAdminEnteringDashboard
                  ? 'association_admin'
                  : isAuthenticatedRegisteredMember
                  ? 'member'
                  : 'visitor',
              tenantId: activeTenantId,
              tenantName: settings.name || currentTenant.name,
              activeSection: activeTab,
            }}
            lang={lang}
            hasMobileBottomNav={true}
            accentColor={settings.themeColors?.primaryColor}
          />
        </Suspense>
      </SafeBoundary>

      {globalVerifiedPaymentOverlay}
      {/* Toast Notifications */}
      <Toast toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
