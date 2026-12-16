import React, { useState, useEffect } from 'react';
import {
  HeartHandshake,
  Plus,
  Edit2,
  Trash2,
  PauseCircle,
  PlayCircle,
  CheckCircle2,
  Users,
  Search,
  Filter,
  Coins,
  Calendar,
  Image as ImageIcon,
  Upload,
  Link,
  Target,
  FileSpreadsheet,
  FileDown,
  ChevronDown,
  X,
  Sparkles,
  Info,
  ShieldCheck,
  AlertTriangle,
  Receipt,
  UserCheck,
  ToggleLeft,
  ToggleRight,
  Eye,
  EyeOff,
  Star,
  Check,
  RotateCcw,
  Video,
  Play,
  Film,
} from 'lucide-react';
import { VideoPlayer, parseVideoUrl, validateVideoUrl } from '../utils/videoUtils';
import { VideoUrlInput } from './VideoUrlInput';
import type {
  DonationCampaign,
  CampaignContribution,
  ContributionTypeConfig,
  CurrentAdminSession,
  AssociationSettings,
  CampaignStatus,
  Language,
} from '../types';
import {
  apiCreateCampaign,
  apiUpdateCampaign,
  apiToggleCampaignStatus,
  apiToggleCampaignVisibility,
  apiDeleteCampaign,
  apiDeleteContribution,
  apiSubmitDonationContribution,
} from '../api/campaignsApi';
import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  OVERSIZED_IMAGE_ERROR_MESSAGE,
  MAX_RAW_IMAGE_INPUT_BYTES,
} from '../utils/webpImageOptimizer';
import { uploadToFirebaseStorage } from '../firebase';
import {
  getStoredContributions,
  getStoredOperations,
  saveContributionsAndOperations,
  getActiveTenantIdFromStorage,
} from '../storage';
import { SmartAmount } from './SmartAmount';
import { resolveAssociationCurrency, getCurrencyLabel, getCurrencyFullName } from '../utils/currencyEngine';
import { isPaidCompletedContribution, resolveActualPaymentState } from '../utils/paymentStatus';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';

interface CampaignsAdminManagerProps {
  campaigns: DonationCampaign[];
  contributions: CampaignContribution[];
  contributionTypes: ContributionTypeConfig[];
  currentSession: CurrentAdminSession | null;
  settings: AssociationSettings;
  lang?: Language;
  canAdd?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  onCampaignsUpdated: (updatedCampaigns: DonationCampaign[]) => void;
  onContributionsUpdated: (updatedContributions: CampaignContribution[]) => void;
  onContributionTypesUpdated?: (updatedTypes: ContributionTypeConfig[]) => void;
  addToast: (type: 'success' | 'error' | 'info', message: string) => void;
}

export const CampaignsAdminManager: React.FC<CampaignsAdminManagerProps> = ({
  campaigns,
  contributions,
  contributionTypes,
  currentSession,
  settings,
  lang: propLang,
  canAdd,
  canEdit,
  canDelete,
  onCampaignsUpdated,
  onContributionsUpdated,
  onContributionTypesUpdated,
  addToast,
}) => {
  const { lang: ctxLang } = useLanguage();
  const lang: Language = propLang || ctxLang || 'ar';
  const isRtl = lang === 'ar';
  // Authoritative permissions check
  const isSuperAdmin = currentSession?.type === 'super_admin' || currentSession?.role === 'main_admin' || currentSession?.isMasterPlatformAdmin === true;
  const effectiveCanAdd = canAdd !== undefined ? canAdd : (isSuperAdmin || currentSession?.subAdmin?.permissions?.campaigns?.canAdd !== false);
  const effectiveCanEdit = canEdit !== undefined ? canEdit : (isSuperAdmin || currentSession?.subAdmin?.permissions?.campaigns?.canEdit !== false);
  const effectiveCanDelete = canDelete !== undefined ? canDelete : (isSuperAdmin || currentSession?.subAdmin?.permissions?.campaigns?.canDelete !== false);
  const assocCurrency = resolveAssociationCurrency(settings);
  const currLabel = getCurrencyLabel(assocCurrency, lang);

  // Tabs: 'campaigns' | 'contributions' (Contribution Types are exclusively managed by Super Admin)
  const [activeTab, setActiveTab] = useState<'campaigns' | 'contributions'>('campaigns');

  // Form Modals
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<DonationCampaign | null>(null);

  // Campaign Deletion Modal State
  const [campaignToDelete, setCampaignToDelete] = useState<DonationCampaign | null>(null);
  const [isDeletingCampaign, setIsDeletingCampaign] = useState(false);

  // Contribution Deletion Modal State
  const [contribToDelete, setContribToDelete] = useState<CampaignContribution | null>(null);
  const [isDeletingContribution, setIsDeletingContribution] = useState(false);

  // Manual Contribution Modal
  const [isManualContributionOpen, setIsManualContributionOpen] = useState(false);
  const [manualCampaignId, setManualCampaignId] = useState<string>('');
  const [manualDonorName, setManualDonorName] = useState('');
  const [manualDonorPhone, setManualDonorPhone] = useState('');
  const [manualAmount, setManualAmount] = useState<number | string>(500);
  const [manualTypeId, setManualTypeId] = useState<string>('');
  const [manualNotes, setManualNotes] = useState('');
  const [manualPaymentMethod, setManualPaymentMethod] = useState<'cash' | 'bank_transfer' | 'check'>('cash');

  // Filtering states
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CampaignStatus>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'visible' | 'hidden'>('all');
  const [selectedCampaignFilter, setSelectedCampaignFilter] = useState<string>('all');
  const [isTogglingVisibility, setIsTogglingVisibility] = useState<Record<string, boolean>>({});
  const [imageUploadProgress, setImageUploadProgress] = useState<number | null>(null);
  const [videoUploadProgress, setVideoUploadProgress] = useState<number | null>(null);
  const [isSavingCampaign, setIsSavingCampaign] = useState(false);
  const [videoExplicitlyCleared, setVideoExplicitlyCleared] = useState(false);
  const [previewVideoCampaign, setPreviewVideoCampaign] = useState<DonationCampaign | null>(null);
  const [previewProofContribution, setPreviewProofContribution] = useState<CampaignContribution | null>(null);

  const resolveActiveCampaignTenantId = (): string => {
    const raw = (settings as any)?.id || currentSession?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
    return !raw || raw === 'portal' ? 'tenant_nour' : raw;
  };

  // Campaign Form State
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    targetProject: '',
    targetAmount: 100000,
    coverImage: 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
    videoUrl: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    status: 'active' as CampaignStatus,
    allowOverfunding: true,
    isVisibleOnStore: true,
  });

  const openCreateModal = () => {
    setEditingCampaign(null);
    setVideoExplicitlyCleared(false);
    setFormData({
      title: '',
      description: '',
      targetProject: '',
      targetAmount: 50000,
      coverImage: 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
      videoUrl: '',
      startDate: new Date().toISOString().slice(0, 10),
      endDate: '',
      status: 'active',
      allowOverfunding: true,
      isVisibleOnStore: true,
    });
    setIsFormOpen(true);
  };

  const openEditModal = (camp: DonationCampaign) => {
    setEditingCampaign(camp);
    setVideoExplicitlyCleared(false);
    setFormData({
      title: camp.title,
      description: camp.description,
      targetProject: camp.targetProject,
      targetAmount: camp.targetAmount,
      coverImage: camp.coverImage,
      videoUrl: camp.videoUrl || '',
      startDate: camp.startDate,
      endDate: camp.endDate || '',
      status: camp.status,
      allowOverfunding: camp.allowOverfunding,
      isVisibleOnStore: camp.isVisibleOnStore !== false,
    });
    setIsFormOpen(true);
  };

  // Image Upload helper (uploads directly to Firebase Cloud Storage with server disk fallback)
  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addToast('error', tr('يرجى اختيار ملف صورة صالح (JPG, PNG, WebP).', lang));
      return;
    }
    if (file.size > MAX_RAW_IMAGE_INPUT_BYTES) {
      addToast('error', tr(OVERSIZED_IMAGE_ERROR_MESSAGE, lang));
      return;
    }
    try {
      setImageUploadProgress(10);
      const currentActiveTenant = resolveActiveCampaignTenantId();
      const permanentUrl = await ensurePermanentImageUrl(file, {
        category: 'campaigns',
        fileName: file.name || 'campaign-cover.webp',
        recordId: editingCampaign?.id,
        tenantId: currentActiveTenant,
        onProgress: (pct) => setImageUploadProgress(pct),
      });
      setFormData((prev) => ({ ...prev, coverImage: permanentUrl }));
      addToast('success', tr('تم رفع وحفظ صورة غلاف الحملة في التخزين الدائم بنجاح (100%).', lang));
    } catch (err: any) {
      addToast('error', err?.message || tr('فشل رفع صورة الغلاف.', lang));
    } finally {
      setImageUploadProgress(null);
      if (e.target) e.target.value = '';
    }
  };

  // Video Upload helper (uploads video file to Firebase Cloud Storage / permanent server & Firestore storage)
  const handleVideoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      addToast('error', tr('يرجى اختيار ملف فيديو صالح (MP4, WebM, MOV).', lang));
      return;
    }
    if (file.size > 200 * 1024 * 1024) {
      addToast('error', tr('حجم الفيديو كبير جداً، يرجى اختيار فيديو أقل من 200 ميغابايت.', lang));
      return;
    }
    try {
      setVideoUploadProgress(5);
      const currentActiveTenant = resolveActiveCampaignTenantId();
      const permanentVideoUrl = await uploadToFirebaseStorage(file, 'campaigns', {
        tenantId: currentActiveTenant,
        category: 'campaigns',
        recordId: editingCampaign?.id,
        fileName: file.name || 'campaign-video.mp4',
        contentType: file.type || 'video/mp4',
        onProgress: (pct) => setVideoUploadProgress(pct),
      });
      setVideoExplicitlyCleared(false);
      setFormData((prev) => ({ ...prev, videoUrl: permanentVideoUrl }));
      addToast('success', tr('تم رفع وحفظ فيديو الحملة في التخزين الدائم بنجاح (100%).', lang));
    } catch (err: any) {
      addToast('error', err?.message || tr('فشل رفع ملف الفيديو.', lang));
    } finally {
      setVideoUploadProgress(null);
      if (e.target) e.target.value = '';
    }
  };

  const handleSaveCampaign = async (e: React.FormEvent) => {
    e.preventDefault();

    if (imageUploadProgress !== null || videoUploadProgress !== null) {
      addToast('info', tr('يرجى الانتظار حتى اكتمال رفع الملفات المرفقة قبل حفظ الحملة.', lang));
      return;
    }
    if (isSavingCampaign) return;

    if (!formData.title.trim()) {
      addToast('error', tr('يرجى إدخال عنوان الحملة.', lang));
      return;
    }
    if (!formData.targetProject.trim()) {
      addToast('error', tr('يرجى تحديد المشروع المستهدف من التبرعات.', lang));
      return;
    }
    const numTarget = Number(formData.targetAmount);
    if (numTarget <= 0) {
      addToast('error', tr('ميزانية المشروع يجب أن تكون أكبر من صفر.', lang));
      return;
    }

    // Validate videoUrl if provided
    const cleanVideoUrl = formData.videoUrl.trim();
    if (cleanVideoUrl) {
      const vidValidation = validateVideoUrl(cleanVideoUrl);
      if (!vidValidation.isValid) {
        addToast(
          'error',
          vidValidation.error ||
            tr('يرجى إدخال رابط فيديو صالح للحملة (يدعم YouTube، YouTube Shorts، Vimeo، أو رابط MP4 مباشر).', lang)
        );
        return;
      }
    }

    const targetTenantId = resolveActiveCampaignTenantId();
    setIsSavingCampaign(true);

    try {
      let finalCoverImage = (formData.coverImage || '').trim();
      if (!finalCoverImage && editingCampaign?.coverImage) {
        finalCoverImage = editingCampaign.coverImage;
      }
      if (finalCoverImage && finalCoverImage.startsWith('data:')) {
        finalCoverImage = await ensurePermanentImageUrl(finalCoverImage, {
          category: 'campaigns',
          fileName: 'campaign-cover.jpg',
          recordId: editingCampaign?.id,
          tenantId: targetTenantId,
        });
      }

      // Preserve existing videoUrl on edit unless a new one was entered or explicitly cleared
      let finalVideoUrl = cleanVideoUrl;
      if (editingCampaign && !cleanVideoUrl && !videoExplicitlyCleared && editingCampaign.videoUrl) {
        finalVideoUrl = editingCampaign.videoUrl;
      }

      const nowIso = new Date().toISOString();
      const payload: Partial<DonationCampaign> & { clearVideo?: boolean } = {
        ...(editingCampaign
          ? {
              id: editingCampaign.id,
              collectedAmount: editingCampaign.collectedAmount,
              progressPercentage: editingCampaign.progressPercentage,
              createdAt: editingCampaign.createdAt,
            }
          : {
              collectedAmount: 0,
              progressPercentage: 0,
              createdAt: nowIso,
            }),
        ...formData,
        coverImage: finalCoverImage,
        videoUrl: finalVideoUrl,
        clearVideo: videoExplicitlyCleared && !finalVideoUrl,
        updatedAt: nowIso,
        tenantId: targetTenantId,
        associationId: targetTenantId,
      };

      if (editingCampaign) {
        const res = await apiUpdateCampaign(editingCampaign.id, payload, currentSession, targetTenantId);
        if (res.success && res.campaign) {
          const savedCamp: DonationCampaign = {
            ...res.campaign,
            coverImage: res.campaign.coverImage || finalCoverImage,
            videoUrl: res.campaign.videoUrl !== undefined ? res.campaign.videoUrl : finalVideoUrl,
            updatedAt: res.campaign.updatedAt || nowIso,
          };
          const updated = campaigns.map((c) => (c.id === editingCampaign.id ? savedCamp : c));
          onCampaignsUpdated(updated);
          addToast('success', tr('تم تعديل وتحديث بيانات حملة التبرع وحفظها في قاعدة البيانات بنجاح.', lang));
          setIsFormOpen(false);
        } else {
          addToast('error', res.error || tr('فشل تحديث الحملة في قاعدة البيانات.', lang));
        }
      } else {
        const res = await apiCreateCampaign(payload, currentSession, targetTenantId);
        if (res.success && res.campaign) {
          const savedCamp: DonationCampaign = {
            ...res.campaign,
            coverImage: res.campaign.coverImage || finalCoverImage,
            videoUrl: res.campaign.videoUrl !== undefined ? res.campaign.videoUrl : finalVideoUrl,
            updatedAt: res.campaign.updatedAt || nowIso,
          };
          const updated = [savedCamp, ...campaigns.filter((c) => c.id !== savedCamp.id)];
          onCampaignsUpdated(updated);
          addToast('success', tr('تم إنشاء وتفعيل حملة التبرع الجديدة وحفظها في قاعدة البيانات بنجاح.', lang));
          setIsFormOpen(false);
        } else {
          addToast('error', res.error || tr('فشل إنشاء الحملة في قاعدة البيانات.', lang));
        }
      }
    } catch (err: any) {
      addToast('error', err?.message || tr('حدث خطأ أثناء حفظ بيانات الحملة.', lang));
    } finally {
      setIsSavingCampaign(false);
    }
  };

  const handleToggleStatus = async (camp: DonationCampaign) => {
    const nextStatus: CampaignStatus = camp.status === 'active' ? 'paused' : 'active';
    const targetTenantId = resolveActiveCampaignTenantId();
    const res = await apiToggleCampaignStatus(camp.id, nextStatus, currentSession, targetTenantId);
    if (res.success && res.campaign) {
      const updated = campaigns.map((c) => (c.id === camp.id ? res.campaign! : c));
      onCampaignsUpdated(updated);
      addToast(
        'info',
        nextStatus === 'active'
          ? `${tr('تم تفعيل استقبال التبرعات للحملة:', lang)} "${camp.title}"`
          : `${tr('تم إيقاف الحملة مؤقتاً:', lang)} "${camp.title}"`
      );
    }
  };

  const handleToggleVisibility = async (camp: DonationCampaign, explicitVisibility?: boolean) => {
    const isCurrentlyVisible = camp.isVisibleOnStore !== false;
    const nextVisibility = explicitVisibility !== undefined ? explicitVisibility : !isCurrentlyVisible;
    const targetTenantId = resolveActiveCampaignTenantId();

    setIsTogglingVisibility((prev) => ({ ...prev, [camp.id]: true }));
    try {
      const res = await apiToggleCampaignVisibility(camp.id, currentSession, nextVisibility, targetTenantId);
      if (res.success && res.campaign) {
        const updated = campaigns.map((c) => (c.id === camp.id ? res.campaign! : c));
        onCampaignsUpdated(updated);
        addToast(
          'success',
          nextVisibility
            ? `● ${tr('تم تفعيل ظهور الحملة على واجهة المتجر بنجاح:', lang)} «${camp.title}»`
            : `● ${tr('تم إخفاء الحملة من واجهة المتجر (جميع البيانات محفوظة):', lang)} «${camp.title}»`
        );
      } else {
        addToast('error', res.error || tr('فشل تغيير حالة ظهور الحملة.', lang));
      }
    } catch (err: any) {
      addToast('error', tr('حدث خطأ أثناء تغيير حالة ظهور الحملة.', lang));
    } finally {
      setIsTogglingVisibility((prev) => ({ ...prev, [camp.id]: false }));
    }
  };

  const handleDeleteCampaign = (camp: DonationCampaign) => {
    if (!effectiveCanDelete) {
      addToast('error', tr('ليس لديك صلاحية أمنية لحذف حملات التبرع والمشاريع.', lang));
      return;
    }
    setCampaignToDelete(camp);
  };

  const handleConfirmDeleteCampaign = async () => {
    if (!campaignToDelete) return;
    if (!effectiveCanDelete) {
      addToast('error', tr('ليس لديك صلاحية أمنية لحذف حملات التبرع والمشاريع.', lang));
      return;
    }

    setIsDeletingCampaign(true);
    const targetTenantId = (settings as any)?.id || currentSession?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
    try {
      const res = await apiDeleteCampaign(campaignToDelete.id, currentSession, targetTenantId);
      if (res.success) {
        const remainingCampaigns = campaigns.filter((c) => c.id !== campaignToDelete.id);
        const remainingContribs = contributions.filter((c) => c.campaignId !== campaignToDelete.id);
        onCampaignsUpdated(remainingCampaigns);
        onContributionsUpdated(remainingContribs);
        addToast('success', `${tr('تم حذف الحملة وجميع سجلات مساهماتها نهائياً بنجاح:', lang)} «${campaignToDelete.title}»`);
        setCampaignToDelete(null);
      } else {
        addToast('error', res.error || tr('تعذر حذف الحملة من قاعدة البيانات.', lang));
      }
    } catch (err: any) {
      addToast('error', tr('حدث خطأ غير متوقع أثناء حذف الحملة.', lang));
    } finally {
      setIsDeletingCampaign(false);
    }
  };

  const handleDeleteContribution = (contrib: CampaignContribution) => {
    if (!effectiveCanDelete) {
      addToast('error', tr('ليس لديك صلاحية أمنية لحذف مساهمات التبرع.', lang));
      return;
    }
    setContribToDelete(contrib);
  };

  const handleConfirmDeleteContribution = async () => {
    if (!contribToDelete) return;
    setIsDeletingContribution(true);
    try {
      const res = await apiDeleteContribution(contribToDelete.id, currentSession);
      if (res.success) {
        const updatedContribs = contributions.map((c) =>
          c.id === contribToDelete.id
            ? { ...c, status: 'unpaid' as const, isNegative: true, amountSign: '-' as const }
            : c
        );
        onContributionsUpdated(updatedContribs);

        // Recalculate campaigns (strictly paid & completed only)
        const camp = campaigns.find((c) => c.id === contribToDelete.campaignId);
        if (camp) {
          const campContribs = updatedContribs.filter(
            (c) => c.campaignId === camp.id && isPaidCompletedContribution(c)
          );
          const newCollected = campContribs.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
          const rawPct = camp.targetAmount > 0 ? (newCollected / camp.targetAmount) * 100 : 0;
          const updatedCamp: DonationCampaign = {
            ...camp,
            collectedAmount: newCollected,
            progressPercentage: Math.round(rawPct * 10) / 10,
          };
          onCampaignsUpdated(campaigns.map((c) => (c.id === camp.id ? updatedCamp : c)));
        }

        window.dispatchEvent(new CustomEvent('transparency_records_updated'));
        addToast('success', `${tr('تم تحويل حالة المساهمة إلى «لم يتم الدفع» وتحديث سجل الشفافية بنجاح:', lang)} «${contribToDelete.donorName}»`);
        setContribToDelete(null);
      } else {
        addToast('error', res.error || tr('تعذر تحديث حالة المساهمة.', lang));
      }
    } catch (err: any) {
      addToast('error', tr('حدث خطأ غير متوقع أثناء تحديث المساهمة.', lang));
    } finally {
      setIsDeletingContribution(false);
    }
  };

  // Manual Contribution handler
  const handleOpenManualContribution = (campId?: string) => {
    setManualCampaignId(campId || campaigns[0]?.id || '');
    setManualDonorName('');
    setManualDonorPhone('');
    setManualAmount(500);
    const defaultType = contributionTypes.find((t) => t.isDefault) || contributionTypes[0];
    setManualTypeId(defaultType?.id || 'type-charity-donation');
    setManualNotes('');
    setManualPaymentMethod('cash');
    setIsManualContributionOpen(true);
  };

  const handleSaveManualContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCampaignId) {
      addToast('error', tr('يرجى اختيار الحملة المستهدفة.', lang));
      return;
    }
    const numAmt = Number(manualAmount);
    if (numAmt <= 0) {
      addToast('error', `${tr('المبلغ يجب أن يكون أكبر من صفر', lang)} (0 ${currLabel}).`);
      return;
    }

    const res = await apiSubmitDonationContribution({
      campaignId: manualCampaignId,
      donorName: manualDonorName.trim() || tr('فاعل خير', lang),
      donorPhone: manualDonorPhone.trim(),
      isAnonymous: !manualDonorName.trim(),
      contributionTypeId: manualTypeId,
      amount: numAmt,
      notes: manualNotes.trim() ? `(${tr('إدخال يدوي من الإدارة', lang)}) ${manualNotes.trim()}` : `(${tr('إدخال يدوي من الإدارة', lang)})`,
      paymentMethod: manualPaymentMethod,
      source: 'admin_manual',
    });

    if (res.success && res.contribution) {
      onContributionsUpdated([res.contribution, ...contributions]);
      if (res.campaign) {
        onCampaignsUpdated(campaigns.map((c) => (c.id === res.campaign!.id ? res.campaign! : c)));
      }

      // Also persist in «سجل المساهمات والانخراطات» and the financial ledger so balance & records update immediately
      try {
        const targetTenant =
          res.contribution.tenantId ||
          res.contribution.associationId ||
          currentSession?.tenantId ||
          'tenant_nour';
        const newOpId = `op-camp-${res.contribution.id}`;
        const memberContribId = `contrib-don-${res.contribution.id}`;

        const currentMemberContribs = getStoredContributions(targetTenant);
        const currentOps = getStoredOperations(targetTenant);

        const isPaidNow = isPaidCompletedContribution(res.contribution);
        const syncedStatus = res.contribution.status || (isPaidNow ? 'completed' : 'pending');
        const syncedPaymentStatus = isPaidNow ? 'paid' : syncedStatus === 'unpaid' ? 'unpaid' : 'pending';

        let nextContribs = currentMemberContribs;
        if (!currentMemberContribs.some((c) => c.id === memberContribId || c.financialOperationId === newOpId)) {
          nextContribs = [
            {
              id: memberContribId,
              memberId: res.contribution.isAnonymous ? 'anonymous-donor' : `donor-${Date.now().toString(36)}`,
              memberCode: res.contribution.isAnonymous ? 'فاعل خير' : 'متبرع',
              memberName: res.contribution.donorName || 'فاعل خير',
              amount: Number(res.contribution.amount) || 0,
              date: res.contribution.date || new Date().toISOString().slice(0, 10),
              time: res.contribution.time || new Date().toTimeString().slice(0, 8),
              createdAt: res.contribution.createdAt || new Date().toISOString(),
              status: syncedStatus as any,
              isPaid: isPaidNow,
              paymentStatus: syncedPaymentStatus as any,
              category: 'donation',
              paymentMethod: (res.contribution.paymentMethod as any) || 'cash',
              notes: `تبرع لحملة: ${res.contribution.campaignTitle}${res.contribution.notes ? ` - ${res.contribution.notes}` : ''}`,
              financialOperationId: newOpId,
              contributionTypeId: res.contribution.contributionTypeId,
              contributionTypeName: res.contribution.contributionTypeName,
              tenantId: targetTenant,
              associationId: targetTenant,
              campaignId: res.contribution.campaignId,
              campaignTitle: res.contribution.campaignTitle,
              donorPhone: res.contribution.donorPhone,
              isAnonymous: res.contribution.isAnonymous,
            },
            ...currentMemberContribs,
          ];
        }

        let nextOps = currentOps;
        if (!currentOps.some((op) => op.id === newOpId) && Number(res.contribution.amount) > 0) {
          nextOps = [
            {
              id: newOpId,
              code: `OP-${new Date().getFullYear()}-${String(currentOps.length + 1).padStart(3, '0')}`,
              type: 'income',
              category: 'donation',
              title: `تبرع لحملة: ${res.contribution.campaignTitle} (${res.contribution.donorName})`,
              description: `مساهمة (${res.contribution.contributionTypeName || 'تبرع مالي'}) - طريقة الدفع: ${res.contribution.paymentMethod || 'نقداً'}`,
              amount: Number(res.contribution.amount) || 0,
              date: res.contribution.date || new Date().toISOString().slice(0, 10),
              status: syncedStatus as any,
              isPaid: isPaidNow,
              paymentStatus: syncedPaymentStatus as any,
              addedBy: res.contribution.donorName || 'إدارة الجمعية',
              createdAt: res.contribution.createdAt || new Date().toISOString(),
              tenantId: targetTenant,
              associationId: targetTenant,
            },
            ...currentOps,
          ];
        }

        await saveContributionsAndOperations(nextContribs, nextOps, targetTenant);
        window.dispatchEvent(new CustomEvent('transparency_records_updated'));
      } catch (syncErr) {
        console.warn('[CampaignsAdminManager] Sync to member contributions warning:', syncErr);
      }

      addToast(
        'success',
        isPaidCompletedContribution(res.contribution)
          ? tr('تم تسجيل المساهمة المدفوعة يدوياً وتحديث الرصيد ونسبة الإنجاز بنجاح.', lang)
          : tr('تم تسجيل المساهمة يدوياً بحالة «قيد المراجعة» (ولن تُحتسب في الرصيد إلا بعد تأكيد الدفع).', lang)
      );
      setIsManualContributionOpen(false);
    } else {
      addToast('error', res.error || tr('فشل تسجيل المساهمة.', lang));
    }
  };

  // Export Contributions CSV
  const handleExportCSV = () => {
    const headers = [
      tr('رقم الوصل', lang),
      tr('الحملة', lang),
      tr('المتبرع', lang),
      tr('الهاتف', lang),
      tr('نوع المساهمة', lang),
      `${tr('المبلغ', lang)} (${currLabel})`,
      tr('الحالة', lang),
      tr('طريقة الدفع', lang),
      tr('التاريخ', lang),
      tr('الوقت', lang),
      tr('ملاحظات', lang),
    ];
    const rows = contributions.map((c) => {
      const st = resolveActualPaymentState(c as any);
      const stLabel =
        st === 'completed'
          ? tr('مكتملة ومدفوعة', lang)
          : st === 'unpaid'
          ? tr('لم يتم الدفع', lang)
          : st === 'rejected'
          ? tr('ملغاة', lang)
          : tr('قيد المراجعة', lang);
      return [
        `"${c.id}"`,
        `"${c.campaignTitle.replace(/"/g, '""')}"`,
        `"${c.donorName.replace(/"/g, '""')}"`,
        `"${c.donorPhone || ''}"`,
        `"${tr(c.contributionTypeName, lang)}"`,
        `"${st === 'unpaid' || st === 'rejected' ? `-${Math.abs(Number(c.amount) || 0)}` : `+${Math.abs(Number(c.amount) || 0)}`}"`,
        `"${stLabel}"`,
        `"${c.paymentMethod === 'bank_transfer' ? tr('تحويل بنكي', lang) : c.paymentMethod === 'cash' ? tr('نقداً', lang) : tr('شيك', lang)}"`,
        `"${c.date}"`,
        `"${c.time || ''}"`,
        `"${(c.notes || '').replace(/"/g, '""')}"`,
      ];
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syomax_campaign_contributions_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    addToast('info', tr('تم تصدير سجل المساهمات كملف CSV بنجاح.', lang));
  };

  // Filtered lists
  const filteredCampaigns = campaigns.filter((camp) => {
    if (statusFilter !== 'all' && camp.status !== statusFilter) return false;
    if (visibilityFilter === 'visible' && camp.isVisibleOnStore === false) return false;
    if (visibilityFilter === 'hidden' && camp.isVisibleOnStore !== false) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        camp.title.toLowerCase().includes(q) ||
        camp.targetProject.toLowerCase().includes(q) ||
        camp.description.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const filteredContributions = contributions.filter((c) => {
    if (selectedCampaignFilter !== 'all' && c.campaignId !== selectedCampaignFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        c.donorName.toLowerCase().includes(q) ||
        c.campaignTitle.toLowerCase().includes(q) ||
        c.contributionTypeName.toLowerCase().includes(q) ||
        (c.notes && c.notes.toLowerCase().includes(q))
      );
    }
    return true;
  });

  // Calculate totals strictly from actually paid & completed contributions
  const totalTargetAll = campaigns.reduce((sum, c) => sum + c.targetAmount, 0);
  const completedContributionsList = contributions.filter((c) => isPaidCompletedContribution(c as any));
  const totalCollectedAll = campaigns.reduce((sum, camp) => {
    const hasCampContribs = contributions.some((c) => c && c.campaignId === camp.id);
    if (hasCampContribs) {
      const paidForCamp = completedContributionsList
        .filter((c) => c.campaignId === camp.id)
        .reduce((s, c) => s + (Number(c.amount) || 0), 0);
      return sum + paidForCamp;
    }
    return sum + (Number(camp.collectedAmount) || 0);
  }, 0);
  const overallProgress = totalTargetAll > 0 ? Math.round((totalCollectedAll / totalTargetAll) * 1000) / 10 : 0;

  return (
    <div className="space-y-6" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Header Banner */}
      <div className="bg-gradient-to-l from-emerald-800 via-emerald-700 to-teal-800 rounded-3xl p-6 sm:p-8 text-white shadow-xl relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-900/60 border border-emerald-500/30 text-emerald-200 text-xs font-semibold mb-2">
              <HeartHandshake className="w-4 h-4 text-amber-300" />
              <span>{tr('إدارة حملات التبرع والمشاريع المستهدفة', lang)}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              {tr('حملات التبرع والمشاريع الخيرية', lang)}
            </h1>
            <p className="text-emerald-100/90 text-sm max-w-2xl mt-1">
              {tr('لوحة متكاملة لإنشاء حملات التبرع لتمويل مشاريع الجمعية، ومتابعة سجلات المساهمات ونسب التحصيل الحية مع التوثيق المالي.', lang)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={openCreateModal}
              className="px-5 py-2.5 rounded-xl bg-white text-emerald-800 hover:bg-emerald-50 font-bold text-sm shadow-md transition-all flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{tr('إضافة حملة تبرع جديدة', lang)}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenManualContribution()}
              className="px-4 py-2.5 rounded-xl bg-emerald-900/80 hover:bg-emerald-950 text-emerald-100 border border-emerald-500/40 font-semibold text-sm transition-all flex items-center gap-2 cursor-pointer"
            >
              <Coins className="w-4 h-4 text-amber-300" />
              <span>{tr('تسجيل مساهمة يدوية', lang)}</span>
            </button>
          </div>
        </div>

        {/* Global Statistics Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-6 border-t border-emerald-600/40 relative z-10">
          <div className="bg-emerald-900/40 backdrop-blur-sm rounded-2xl p-3 border border-emerald-500/30">
            <span className="text-xs text-emerald-200 block">{tr('إجمالي الحملات', lang)}</span>
            <span className="text-lg sm:text-2xl font-bold text-white mt-1 block">
              {campaigns.length} {tr('حملة', lang)}
            </span>
          </div>
          <div className="bg-emerald-900/40 backdrop-blur-sm rounded-2xl p-3 border border-emerald-500/30">
            <span className="text-xs text-emerald-200 block">{tr('الأهداف المالية المستهدفة', lang)}</span>
            <div className="mt-1">
              <SmartAmount
                amount={totalTargetAll}
                baseCurrencyCode={assocCurrency.code}
                layout="stacked"
                primaryClassName="text-lg sm:text-2xl font-bold text-white"
                secondaryClassName="text-[11px] text-emerald-200/90 font-semibold block"
              />
            </div>
          </div>
          <div className="bg-emerald-900/40 backdrop-blur-sm rounded-2xl p-3 border border-emerald-500/30">
            <span className="text-xs text-emerald-200 block">{tr('إجمالي التبرعات المحصلة فعلياً', lang)}</span>
            <div className="mt-1">
              <SmartAmount
                amount={totalCollectedAll}
                baseCurrencyCode={assocCurrency.code}
                layout="stacked"
                primaryClassName="text-lg sm:text-2xl font-bold text-amber-300"
                secondaryClassName="text-[11px] text-amber-200/90 font-semibold block"
              />
            </div>
          </div>
          <div className="bg-emerald-900/40 backdrop-blur-sm rounded-2xl p-3 border border-emerald-500/30">
            <span className="text-xs text-emerald-200 block">{tr('المساهمات المعتمدة والمكتملة', lang)}</span>
            <span className="text-lg sm:text-2xl font-bold text-emerald-100 mt-1 block">
              {completedContributionsList.length} / {contributions.length} {tr('مساهمة', lang)}
            </span>
          </div>
        </div>
      </div>

      {/* Main Navigation Tabs */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('campaigns')}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
              activeTab === 'campaigns'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Target className="w-4 h-4" />
            <span>{tr('الحملات', lang)} ({campaigns.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('contributions')}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
              activeTab === 'contributions'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Receipt className="w-4 h-4" />
            <span>{tr('سجل التبرعات والمساهمات', lang)} ({contributions.length})</span>
          </button>
        </div>

        {activeTab === 'contributions' && (
          <button
            type="button"
            onClick={handleExportCSV}
            className="px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-300 hover:border-emerald-500 transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>{tr('تصدير كملف Excel / CSV', lang)}</span>
          </button>
        )}
      </div>

      {/* ===================== TAB 1: CAMPAIGNS LIST ===================== */}
      {activeTab === 'campaigns' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr('ابحث عن حملة أو مشروع...', lang)}
                className="w-full ps-9 pe-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400">{tr('الظهور بالمتجر:', lang)}</span>
                <select
                  value={visibilityFilter}
                  onChange={(e) => setVisibilityFilter(e.target.value as any)}
                  className="text-xs py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none cursor-pointer font-medium"
                >
                  <option value="all">{tr('الكل', lang)} ({campaigns.length})</option>
                  <option value="visible">{tr('ظاهرة بالمتجر', lang)} ({campaigns.filter((c) => c.isVisibleOnStore !== false).length})</option>
                  <option value="hidden">{tr('مخفية عن المتجر', lang)} ({campaigns.filter((c) => c.isVisibleOnStore === false).length})</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400">{tr('تصفية الحالة:', lang)}</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as any)}
                  className="text-xs py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none cursor-pointer font-medium"
                >
                  <option value="all">{tr('جميع الحالات', lang)}</option>
                  <option value="active">{tr('نشطة فقط', lang)}</option>
                  <option value="paused">{tr('متوقفة مؤقتاً', lang)}</option>
                  <option value="completed">{tr('مكتملة', lang)}</option>
                </select>
              </div>
            </div>
          </div>

          {/* Campaigns Table / Cards */}
          {filteredCampaigns.length === 0 ? (
            <div className="text-center py-12 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6">
              <HeartHandshake className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <h3 className="text-lg font-bold text-slate-700 dark:text-slate-300">{tr('لا توجد حملات تبرع مطابقة', lang)}</h3>
              <p className="text-xs text-slate-500 mt-1">{tr('ابدأ بإنشاء أول حملة تبرع لمشاريع الجمعية الآن.', lang)}</p>
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-4 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md cursor-pointer"
              >
                + {tr('إنشاء حملة تبرع جديدة', lang)}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredCampaigns.map((camp) => {
                const target = camp.targetAmount || 0;
                const collected = camp.collectedAmount || 0;
                const rawPct = target > 0 ? (collected / target) * 100 : 0;
                const progressPct = camp.progressPercentage ?? Math.round(rawPct * 10) / 10;
                const visualProgress = Math.min(100, Math.max(0, (collected / (target || 1)) * 100));
                const isCompleted = camp.status === 'completed' || collected >= target;
                const isPaused = camp.status === 'paused';

                return (
                  <div
                    key={camp.id}
                    className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm hover:shadow-md transition-all flex flex-col justify-between"
                  >
                    <div>
                      {/* Image header */}
                      <div className="relative h-44 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <img
                          key={`${camp.id}-${camp.coverImage}-${camp.updatedAt || ''}`}
                          src={camp.coverImage}
                          alt={camp.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/20" />

                        {/* Visibility badge on top left of image */}
                        <div className="absolute top-3 left-3">
                          <button
                            type="button"
                            onClick={() => handleToggleVisibility(camp)}
                            disabled={isTogglingVisibility[camp.id]}
                            className={`px-2.5 py-1 rounded-full text-xs font-bold backdrop-blur-md shadow-md flex items-center gap-1.5 transition-all cursor-pointer ${
                              camp.isVisibleOnStore !== false
                                ? 'bg-emerald-950/85 text-emerald-200 border border-emerald-400/40 hover:bg-emerald-900'
                                : 'bg-slate-900/85 text-amber-300 border border-amber-400/40 hover:bg-slate-800'
                            }`}
                            title={tr('انقر لتغيير ظهور الحملة على واجهة المتجر', lang)}
                          >
                            {camp.isVisibleOnStore !== false ? (
                              <>
                                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                                <span>{tr('ظاهرة على المتجر', lang)}</span>
                              </>
                            ) : (
                              <>
                                <span className="w-2 h-2 rounded-full bg-amber-400" />
                                <span>{tr('مخفية عن المتجر', lang)}</span>
                              </>
                            )}
                          </button>
                        </div>

                        {/* Video badge on image if videoUrl exists */}
                        {camp.videoUrl && (
                          <div className="absolute top-3 left-36">
                            <button
                              type="button"
                              onClick={() => setPreviewVideoCampaign(camp)}
                              className="px-2.5 py-1 rounded-full text-xs font-bold bg-rose-600/90 hover:bg-rose-700 text-white backdrop-blur-md shadow-md flex items-center gap-1 transition-all cursor-pointer"
                              title={tr('مشاهدة ومعاينة الفيديو التعريفي للحملة', lang)}
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>{tr('فيديو تعريفي', lang)}</span>
                            </button>
                          </div>
                        )}

                        {/* Status Toggle on image */}
                        <div className="absolute top-3 right-3">
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(camp)}
                            className={`px-2.5 py-1 rounded-full text-xs font-bold backdrop-blur-md shadow-md flex items-center gap-1 cursor-pointer ${
                              camp.status === 'active'
                                ? 'bg-emerald-600/90 text-white'
                                : camp.status === 'paused'
                                ? 'bg-amber-600/90 text-white'
                                : 'bg-blue-600/90 text-white'
                            }`}
                          >
                            {camp.status === 'active' && <PlayCircle className="w-3.5 h-3.5" />}
                            {camp.status === 'paused' && <PauseCircle className="w-3.5 h-3.5" />}
                            {camp.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                            <span>
                              {camp.status === 'active'
                                ? tr('نشطة', lang)
                                : camp.status === 'paused'
                                ? tr('متوقفة مؤقتاً', lang)
                                : tr('مكتملة', lang)}
                            </span>
                          </button>
                        </div>

                        {/* Target Project tag */}
                        <div className="absolute bottom-3 right-3 left-3">
                          <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-black/60 text-emerald-200 border border-emerald-500/30 truncate block">
                            {tr('المشروع المستهدف:', lang)} {camp.targetProject}
                          </span>
                        </div>
                      </div>

                      {/* Content */}
                      <div className="p-5">
                        <h3 className="font-bold text-slate-900 dark:text-white text-base line-clamp-1">
                          {camp.title}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                          {camp.description}
                        </p>

                        {/* Metrics Bar */}
                        <div className="mt-4 p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-100 dark:border-slate-800">
                          <div className="flex justify-between items-start text-xs mb-1 gap-2">
                            <span className="text-slate-500">{tr('تم جمع:', lang)}</span>
                            <SmartAmount
                              amount={collected}
                              baseCurrencyCode={assocCurrency.code}
                              layout="inline"
                              primaryClassName="font-bold text-emerald-600 dark:text-emerald-400"
                            />
                          </div>
                          <div className="flex justify-between items-start text-xs mb-2 gap-2">
                            <span className="text-slate-500">{tr('الهدف المالي:', lang)}</span>
                            <SmartAmount
                              amount={target}
                              baseCurrencyCode={assocCurrency.code}
                              layout="inline"
                              primaryClassName="font-bold text-slate-800 dark:text-slate-200"
                            />
                          </div>

                          {/* Progress bar */}
                          <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                            <div
                              className="bg-emerald-600 h-full rounded-full transition-all"
                              style={{ width: `${visualProgress}%` }}
                            />
                          </div>
                          <div className="flex justify-between text-[11px] text-slate-400 mt-1">
                            <span>{tr('نسبة الإنجاز:', lang)} {progressPct}%</span>
                            <span>
                              {collected >= target ? (
                                `${tr('اكتمل الهدف', lang)} 🎉`
                              ) : (
                                <>
                                  {tr('المتبقي:', lang)}{' '}
                                  <SmartAmount
                                    amount={Math.max(0, target - collected)}
                                    baseCurrencyCode={assocCurrency.code}
                                    layout="inline"
                                  />
                                </>
                              )}
                            </span>
                          </div>
                        </div>

                        {/* Direct Store Visibility Control Box */}
                        <div
                          className={`mt-3 p-3 rounded-2xl border transition-all flex items-center justify-between gap-2.5 ${
                            camp.isVisibleOnStore !== false
                              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200/90 dark:border-emerald-800/60'
                              : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900/50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {camp.isVisibleOnStore !== false ? (
                              <>
                                <span className="relative flex h-2.5 w-2.5 shrink-0">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                                </span>
                                <div className="flex flex-col min-w-0">
                                  <span className="text-xs font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-1 truncate">
                                    <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span>● {tr('ظاهرة على المتجر', lang)}</span>
                                  </span>
                                  <span className="text-[10.5px] text-emerald-700/80 dark:text-emerald-400/80 truncate">
                                    {tr('متاحة لزوار المتجر للتبرع المباشر', lang)}
                                  </span>
                                </div>
                              </>
                            ) : (
                              <>
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500 shrink-0"></span>
                                <div className="flex flex-col min-w-0">
                                  <span className="text-xs font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1 truncate">
                                    <EyeOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <span>● {tr('مخفية عن المتجر', lang)}</span>
                                  </span>
                                  <span className="text-[10.5px] text-amber-700/80 dark:text-amber-400/80 truncate">
                                    {tr('محفوظة دون حذف وتبرعاتها مسجلة', lang)}
                                  </span>
                                </div>
                              </>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleToggleVisibility(camp)}
                            disabled={isTogglingVisibility[camp.id]}
                            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer ${
                              camp.isVisibleOnStore !== false
                                ? 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
                                : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-emerald-600/20'
                            }`}
                            title={
                              camp.isVisibleOnStore !== false
                                ? tr('انقر لإخفاء الحملة من واجهة المتجر', lang)
                                : tr('انقر لإظهار الحملة على واجهة المتجر', lang)
                            }
                          >
                            {isTogglingVisibility[camp.id] ? (
                              <span className="text-[11px]">{tr('جاري التحديث...', lang)}</span>
                            ) : camp.isVisibleOnStore !== false ? (
                              <>
                                <ToggleRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                <span>{tr('إخفاء', lang)}</span>
                              </>
                            ) : (
                              <>
                                <ToggleLeft className="w-4 h-4 text-emerald-200" />
                                <span>{tr('تفعيل الظهور', lang)}</span>
                              </>
                            )}
                          </button>
                        </div>

                        {/* Dates info */}
                        <div className="flex items-center justify-between text-[11px] text-slate-400 mt-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <span>{tr('بدأت:', lang)} {camp.startDate}</span>
                          <span>{camp.endDate ? `${tr('تنتهي:', lang)} ${camp.endDate}` : tr('مستمرة دون تحديد', lang)}</span>
                        </div>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="p-4 pt-0 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(camp)}
                          className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                          title={tr('تعديل الحملة', lang)}
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {camp.videoUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewVideoCampaign(camp)}
                            className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition-colors cursor-pointer"
                            title={tr('مشاهدة الفيديو التعريفي للحملة', lang)}
                          >
                            <Video className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteCampaign(camp)}
                          className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition-colors cursor-pointer"
                          title={tr('حذف الحملة', lang)}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenManualContribution(camp.id)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer border border-emerald-200 dark:border-emerald-800"
                        >
                          <Coins className="w-3.5 h-3.5 text-amber-500" />
                          <span>{tr('إضافة مساهمة', lang)}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCampaignFilter(camp.id);
                            setActiveTab('contributions');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 text-xs font-bold transition-colors cursor-pointer"
                        >
                          <span>{tr('سجل التبرعات', lang)}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ===================== TAB 2: CONTRIBUTIONS LOG ===================== */}
      {activeTab === 'contributions' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr('ابحث بالاسم أو رقم الوصل أو الملاحظات...', lang)}
                className="w-full ps-9 pe-3 py-2 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>

            <div className="flex items-center gap-3 w-full sm:w-auto justify-end flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-500">{tr('الحملة:', lang)}</span>
                <select
                  value={selectedCampaignFilter}
                  onChange={(e) => setSelectedCampaignFilter(e.target.value)}
                  className="text-xs py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none cursor-pointer"
                >
                  <option value="all">{tr('جميع الحملات', lang)}</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => handleOpenManualContribution()}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{tr('تسجيل مساهمة جديدة', lang)}</span>
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs sm:text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold">
                  <tr>
                    <th className="p-3.5">{tr('المتبرع', lang)}</th>
                    <th className="p-3.5">{tr('الحملة المستهدفة', lang)}</th>
                    <th className="p-3.5">{tr('نوع المساهمة', lang)}</th>
                    <th className="p-3.5">{tr('المبلغ', lang)}</th>
                    <th className="p-3.5">{tr('طريقة الدفع', lang)}</th>
                    <th className="p-3.5">{tr('إثبات الدفع', lang)}</th>
                    <th className="p-3.5">{tr('التاريخ والوقت', lang)}</th>
                    <th className="p-3.5">{tr('الحالة', lang)}</th>
                    <th className="p-3.5">{tr('ملاحظات', lang)}</th>
                    <th className="p-3.5 text-center">{tr('إجراءات', lang)}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                  {filteredContributions.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="p-8 text-center text-slate-400">
                        {tr('لا توجد مساهمات مسجلة مطابقة للبحث', lang)}
                      </td>
                    </tr>
                  ) : (
                    filteredContributions.map((c) => {
                      const proofUrl = c.proofImageUrl || c.receiptUrl;
                      return (
                        <tr key={c.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="p-3.5">
                            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                              {c.isAnonymous ? (
                                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs">
                                  {tr('فاعل خير (مجهول)', lang)}
                                </span>
                              ) : (
                                <span>{c.donorName}</span>
                              )}
                            </div>
                            {c.donorPhone && (
                              <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                                {c.donorPhone}
                              </div>
                            )}
                          </td>
                          <td className="p-3.5">
                            <span className="font-medium text-slate-800 dark:text-slate-200">
                              {c.campaignTitle}
                            </span>
                          </td>
                          <td className="p-3.5">
                            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold">
                              {tr(c.contributionTypeName, lang)}
                            </span>
                          </td>
                          <td className="p-3.5">
                            {c.isFinancial ? (() => {
                              const rowState = resolveActualPaymentState(c as any);
                              const isNeg = rowState === 'unpaid' || rowState === 'rejected';
                              return (
                                <SmartAmount
                                  amount={Math.abs(Number(c.amount) || 0)}
                                  baseCurrencyCode={assocCurrency.code}
                                  sign={isNeg ? '-' : '+'}
                                  layout="stacked"
                                  primaryClassName={`font-bold text-base ${
                                    rowState === 'completed'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : isNeg
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                  secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                                />
                              );
                            })() : (
                              <span className="text-slate-400 text-xs">{tr('مساهمة عينية / تطوعية', lang)}</span>
                            )}
                          </td>
                          <td className="p-3.5 text-xs">
                            {c.paymentMethod === 'bank_transfer'
                              ? tr('تحويل بنكي', lang)
                              : c.paymentMethod === 'cash'
                              ? tr('نقداً', lang)
                              : tr('شيك بنكي', lang)}
                          </td>
                          <td className="p-3.5 text-xs whitespace-nowrap">
                            {proofUrl ? (
                              <button
                                type="button"
                                onClick={() => setPreviewProofContribution(c)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-bold text-xs transition cursor-pointer"
                                title={tr('مراجعة ومعاينة صورة إثبات التحويل البنكي', lang)}
                              >
                                <ImageIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                <span>{tr('عرض إثبات الدفع', lang)}</span>
                              </button>
                            ) : (
                              <span className="text-slate-400 text-[11px]">{tr('غير مرفق', lang)}</span>
                            )}
                          </td>
                          <td className="p-3.5 text-xs text-slate-500 font-mono">
                            <div>{c.date}</div>
                            {c.time && <div className="text-[10px] text-slate-400">{c.time}</div>}
                          </td>
                          <td className="p-3.5 text-xs whitespace-nowrap">
                            {(() => {
                              const rowState = resolveActualPaymentState(c as any);
                              return (
                                <span
                                  className={`px-2 py-0.5 rounded-md font-bold text-xs ${
                                    rowState === 'pending'
                                      ? 'bg-amber-50 text-amber-800 border border-amber-300'
                                      : rowState === 'unpaid' || rowState === 'rejected'
                                      ? 'bg-rose-50 text-rose-800 border border-rose-300'
                                      : 'bg-emerald-50 text-emerald-800 border border-emerald-300'
                                  }`}
                                >
                                  {rowState === 'pending'
                                    ? `⏳ ${tr('قيد المراجعة', lang)}`
                                    : rowState === 'unpaid'
                                    ? `🔴 ${tr('لم يتم الدفع', lang)}`
                                    : rowState === 'rejected'
                                    ? `❌ ${tr('ملغاة', lang)}`
                                    : `🟢 ${tr('مكتملة', lang)}`}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="p-3.5 text-xs max-w-xs truncate text-slate-500" title={c.notes}>
                            {c.notes || '-'}
                          </td>
                          <td className="p-3.5 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {proofUrl && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewProofContribution(c)}
                                  className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors cursor-pointer"
                                  title={tr('معاينة صورة إثبات الدفع', lang)}
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteContribution(c)}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                title={tr('حذف المساهمة وإعادة الخصم', lang)}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ===================== MODAL: CREATE / EDIT CAMPAIGN ===================== */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto animate-fadeIn">
          <div className="relative w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden my-auto">
            {/* Modal Header */}
            <div className="bg-gradient-to-l from-emerald-800 to-teal-800 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HeartHandshake className="w-6 h-6 text-amber-300" />
                <h3 className="text-lg font-bold">
                  {editingCampaign ? tr('تعديل بيانات حملة التبرع', lang) : tr('إضافة حملة تبرع جديدة', lang)}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="p-1.5 rounded-full hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSaveCampaign} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {/* Title */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('عنوان الحملة', lang)} *
                </label>
                <input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  placeholder={tr('مثال: حملة كفالة اليتيم', lang)}
                  className="w-full p-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              {/* Target Project */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('المشروع المستهدف من التبرعات', lang)} *
                </label>
                <input
                  type="text"
                  required
                  value={formData.targetProject}
                  onChange={(e) => setFormData({ ...formData, targetProject: e.target.value })}
                  placeholder={tr('مثال: تجهيز مكتبة أطفال / كفالة 50 أسرة معوزة', lang)}
                  className="w-full p-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              {/* Target Amount */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('ميزانية المشروع / الهدف المالي', lang)} ({getCurrencyFullName(assocCurrency, lang)} - {currLabel}) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={formData.targetAmount}
                    onChange={(e) => setFormData({ ...formData, targetAmount: Number(e.target.value) })}
                    className="w-full p-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none font-bold"
                  />
                </div>

                {/* Status */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('حالة الحملة', lang)}
                  </label>
                  <select
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value as any })}
                    className="w-full p-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none cursor-pointer"
                  >
                    <option value="active">{tr('نشطة (تستقبل التبرعات الآن)', lang)}</option>
                    <option value="paused">{tr('متوقفة مؤقتاً', lang)}</option>
                    <option value="completed">{tr('مكتملة', lang)}</option>
                  </select>
                </div>
              </div>

              {/* Cover Image */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('صورة الحملة الرئيسية (رابط مباشر أو رفع من الجهاز)', lang)}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={formData.coverImage}
                    onChange={(e) => setFormData({ ...formData, coverImage: e.target.value })}
                    placeholder="https://images.unsplash.com/..."
                    className="flex-1 p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                  <label className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer flex items-center gap-1 text-slate-700 dark:text-slate-300">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{imageUploadProgress !== null ? `${tr('جارٍ الرفع', lang)} (${imageUploadProgress}%)` : tr('رفع صورة', lang)}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageFileChange}
                      className="hidden"
                    />
                  </label>
                </div>

                {imageUploadProgress !== null && (
                  <div className="mt-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-emerald-600 h-full transition-all duration-200"
                      style={{ width: `${imageUploadProgress}%` }}
                    />
                  </div>
                )}

                {/* Preview Image */}
                {formData.coverImage && (
                  <div className="mt-2 h-28 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
                    <img
                      src={formData.coverImage}
                      alt={tr('معاينة', lang)}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}
              </div>

              {/* Promotional Video URL & Direct Video Upload & Live Preview */}
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200">
                    <Video className="w-4 h-4 text-rose-500" />
                    <span>{tr('فيديو تعريفي للحملة (رابط أو رفع فيديو من الجهاز)', lang)}</span>
                    <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                      ({tr('اختياري', lang)})
                    </span>
                  </label>
                  {formData.videoUrl && formData.videoUrl.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setVideoExplicitlyCleared(true);
                        setFormData({ ...formData, videoUrl: '' });
                      }}
                      className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:text-rose-700 flex items-center gap-1 cursor-pointer transition-colors"
                      title={tr('حذف الفيديو', lang)}
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{tr('حذف الفيديو', lang)}</span>
                    </button>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tr('أدخل رابط فيديو ترويجي من YouTube أو Vimeo أو قم برفع ملف فيديو مباشر (MP4 / WebM) لحفظه بشكل دائم مع الحملة.', lang)}
                </p>

                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <div className="absolute inset-y-0 start-0 ps-3 flex items-center pointer-events-none text-slate-400 z-20">
                      <Film className="w-4 h-4" />
                    </div>
                    <VideoUrlInput
                      value={formData.videoUrl}
                      onValueChange={(val) => {
                        if (val.trim()) setVideoExplicitlyCleared(false);
                        setFormData({ ...formData, videoUrl: val });
                      }}
                      placeholder="https://www.youtube.com/watch?v=... / https://vimeo.com/..."
                      className="w-full ps-9 pe-9 py-2.5 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-rose-500 focus:border-rose-500 outline-none transition-all placeholder:font-sans placeholder:text-slate-400"
                    />
                    {formData.videoUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setVideoExplicitlyCleared(true);
                          setFormData({ ...formData, videoUrl: '' });
                        }}
                        className="absolute inset-y-0 end-0 pe-3 flex items-center text-slate-400 hover:text-rose-500 transition-colors cursor-pointer z-20"
                        title={tr('مسح الحقل', lang)}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <label className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer flex items-center gap-1.5 text-slate-700 dark:text-slate-300 shrink-0">
                    <Upload className="w-3.5 h-3.5 text-rose-500" />
                    <span>{videoUploadProgress !== null ? `${tr('جارٍ الرفع', lang)} (${videoUploadProgress}%)` : tr('رفع فيديو', lang)}</span>
                    <input
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime,video/*"
                      onChange={handleVideoFileChange}
                      className="hidden"
                    />
                  </label>
                </div>

                {videoUploadProgress !== null && (
                  <div className="mt-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-rose-600 h-full transition-all duration-200"
                      style={{ width: `${videoUploadProgress}%` }}
                    />
                  </div>
                )}

                {/* Live Video Preview Box Before Saving */}
                {formData.videoUrl && formData.videoUrl.trim() && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700">
                    {(() => {
                      const videoInfo = parseVideoUrl(formData.videoUrl);
                      if (videoInfo.isValid) {
                        const platformLabel =
                          videoInfo.platform === 'youtube'
                            ? 'YouTube'
                            : videoInfo.platform === 'vimeo'
                            ? 'Vimeo'
                            : tr('فيديو مباشر MP4', lang);
                        return (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="w-4 h-4" />
                                <span>{tr('معاينة الفيديو المباشرة قبل الحفظ:', lang)}</span>
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                                {tr('منصة الفيديو:', lang)} {platformLabel}
                              </span>
                            </div>
                            <div className="rounded-2xl overflow-hidden border border-slate-300 dark:border-slate-700 shadow-sm bg-black">
                              <VideoPlayer
                                url={formData.videoUrl.trim()}
                                title={formData.title || tr('معاينة فيديو الحملة', lang)}
                                aspectRatio="video"
                                showPlatformBadge={true}
                                lazy={false}
                              />
                            </div>
                          </div>
                        );
                      } else {
                        return (
                          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            <div>
                              <p className="font-bold">{tr('الرابط المدخل غير مكتمل أو غير مدعوم حالياً', lang)}</p>
                              <p className="text-[11px] mt-0.5 text-amber-700 dark:text-amber-400">
                                {tr('تأكد من نسخ الرابط كاملاً من شريط المتصفح (مثال: YouTube watch/shorts، Vimeo، أو رابط MP4 مباشر).', lang)}
                              </p>
                            </div>
                          </div>
                        );
                      }
                    })()}
                  </div>
                )}
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('وصف الحملة وتفاصيل المشروع', lang)}
                </label>
                <textarea
                  rows={3}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder={tr('اكتب نبذة توضيحية عن أهداف الحملة والفئة المستفيدة وأوجه الصرف...', lang)}
                  className="w-full p-2.5 text-xs sm:text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              {/* Dates */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('تاريخ بدء الحملة', lang)}
                  </label>
                  <input
                    type="date"
                    value={formData.startDate}
                    onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                    className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('تاريخ انتهاء الحملة (اختياري)', lang)}
                  </label>
                  <input
                    type="date"
                    value={formData.endDate}
                    onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
                    className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                </div>
              </div>

              {/* Store Visibility Setting - ظهور الحملة على واجهة المتجر */}
              <div className="p-3.5 sm:p-4 rounded-2xl border bg-slate-50/90 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 transition-all">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                        {tr('ظهور الحملة على واجهة المتجر', lang)}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1 ${
                          formData.isVisibleOnStore
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                        }`}
                      >
                        {formData.isVisibleOnStore ? (
                          <>
                            <Eye className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                            <span>{tr('مفعّلة (ON)', lang)}</span>
                          </>
                        ) : (
                          <>
                            <EyeOff className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                            <span>{tr('معطّلة (OFF)', lang)}</span>
                          </>
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                      {formData.isVisibleOnStore
                        ? tr('الحملة ظاهرة حالياً على واجهة المتجر للزوار، ومتاحة للتبرع المباشر.', lang)
                        : tr('الحملة مخفية عن واجهة المتجر. (مهم: تعطيل الظهور لا يحذف الحملة أو أي من التبرعات والمساهمات المسجلة).', lang)}
                    </p>
                  </div>

                  {/* Switch ON / OFF Buttons */}
                  <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-700 self-start sm:self-auto shrink-0 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, isVisibleOnStore: true })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                        formData.isVisibleOnStore
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{tr('مفعّلة (ON)', lang)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, isVisibleOnStore: false })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                        !formData.isVisibleOnStore
                          ? 'bg-amber-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>{tr('معطّلة (OFF)', lang)}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Allow Overfunding */}
              <div className="pt-2">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.allowOverfunding}
                    onChange={(e) => setFormData({ ...formData, allowOverfunding: e.target.checked })}
                    className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4 cursor-pointer"
                  />
                  <span>{tr('السماح بمواصلة التبرع حتى بعد اكتمال الهدف المالي (100%)', lang)}</span>
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 ms-6 mt-0.5">
                  {tr('إذا تم إلغاء التحديد، سيتم إغلاق الحملة تلقائياً عند تحصيل 100% من الهدف.', lang)}
                </p>
              </div>

              {/* Submit Buttons */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  disabled={isSavingCampaign || imageUploadProgress !== null || videoUploadProgress !== null}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  {tr('إلغاء', lang)}
                </button>
                <button
                  type="submit"
                  disabled={isSavingCampaign || imageUploadProgress !== null || videoUploadProgress !== null}
                  className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md cursor-pointer disabled:opacity-60"
                >
                  {imageUploadProgress !== null || videoUploadProgress !== null
                    ? tr('جارٍ رفع الملفات...', lang)
                    : isSavingCampaign
                    ? tr('جارٍ حفظ الحملة وتأكيد قاعدة البيانات...', lang)
                    : editingCampaign
                    ? tr('حفظ التعديلات', lang)
                    : tr('إنشاء وتفعيل الحملة', lang)}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================== MODAL: MANUAL CONTRIBUTION ===================== */}
      {isManualContributionOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto animate-fadeIn">
          <div className="relative w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden my-auto">
            <div className="bg-gradient-to-l from-emerald-800 to-teal-800 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Coins className="w-5 h-5 text-amber-300" />
                <h3 className="text-base font-bold">{tr('تسجيل مساهمة يدوية من الإدارة', lang)}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsManualContributionOpen(false)}
                className="p-1.5 rounded-full hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveManualContribution} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('الحملة المستهدفة', lang)} *
                </label>
                <select
                  required
                  value={manualCampaignId}
                  onChange={(e) => setManualCampaignId(e.target.value)}
                  className="w-full p-2.5 text-xs sm:text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none cursor-pointer"
                >
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} ({c.targetProject})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('اسم المتبرع (أو اتركه فارغاً لفاعل خير)', lang)}
                  </label>
                  <input
                    type="text"
                    value={manualDonorName}
                    onChange={(e) => setManualDonorName(e.target.value)}
                    placeholder={tr('فاعل خير', lang)}
                    className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('رقم الهاتف (اختياري)', lang)}
                  </label>
                  <input
                    type="tel"
                    value={manualDonorPhone}
                    onChange={(e) => setManualDonorPhone(e.target.value)}
                    placeholder="06XXXXXXXX"
                    className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('المبلغ', lang)} ({currLabel}) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    className="w-full p-2 text-sm font-bold rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                  />
                  {Number(manualAmount) > 0 && (
                    <div className="text-[10px] text-slate-500 mt-1">
                      <SmartAmount amount={Number(manualAmount)} baseCurrencyCode={assocCurrency.code} layout="inline" />
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {tr('طريقة الدفع', lang)}
                  </label>
                  <select
                    value={manualPaymentMethod}
                    onChange={(e) => setManualPaymentMethod(e.target.value as any)}
                    className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none cursor-pointer"
                  >
                    <option value="cash">{tr('نقداً بمقر الجمعية', lang)}</option>
                    <option value="bank_transfer">{tr('تحويل بنكي', lang)}</option>
                    <option value="check">{tr('شيك بنكي', lang)}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('نوع المساهمة', lang)}
                </label>
                <select
                  value={manualTypeId}
                  onChange={(e) => setManualTypeId(e.target.value)}
                  className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none cursor-pointer"
                >
                  {contributionTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {lang === 'fr' && t.nameFr ? t.nameFr : lang !== 'ar' && t.nameEn ? t.nameEn : tr(t.nameAr, lang)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {tr('ملاحظات أو توثيق إضافي', lang)}
                </label>
                <textarea
                  rows={2}
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder={tr('ملاحظات حول مصدر المساهمة أو رقم الشيك أو الوصل...', lang)}
                  className="w-full p-2 text-xs rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsManualContributionOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  {tr('إلغاء', lang)}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md cursor-pointer"
                >
                  {tr('تأكيد وحفظ المساهمة', lang)}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          CAMPAIGN DELETION CONFIRMATION MODAL (حذف الحملة والمشروع الخيري نهائياً)
          ========================================================================= */}
      {campaignToDelete && (
        <div
          id="modal-delete-campaign-confirm"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn"
          dir={isRtl ? 'rtl' : 'ltr'}
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-5 animate-scaleUp">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-3 text-rose-600 dark:text-rose-400">
                <div className="p-2.5 rounded-2xl bg-rose-100 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900">
                  <Trash2 className="w-6 h-6 text-rose-600 dark:text-rose-400" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-white">
                    {tr('هل أنت متأكد من حذف هذا النشاط / الحملة؟', lang)}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr('حذف نهائي ودائم من قاعدة بيانات الجمعية', lang)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isDeletingCampaign) setCampaignToDelete(null);
                }}
                disabled={isDeletingCampaign}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Campaign Summary */}
            <div className="p-4 rounded-2xl bg-rose-50/50 dark:bg-rose-950/20 border border-rose-100 dark:border-rose-900/40 space-y-2">
              <span className="text-xs font-bold text-rose-800 dark:text-rose-300">{tr('اسم الحملة المستهدفة:', lang)}</span>
              <p className="text-sm font-black text-slate-900 dark:text-white">
                «{campaignToDelete.title}»
              </p>
              <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400 pt-1 border-t border-rose-200/50 dark:border-rose-900/40">
                <div>
                  {tr('المبلغ المحصل:', lang)} <span className="font-bold text-emerald-600 dark:text-emerald-400">{(campaignToDelete.collectedAmount || 0).toLocaleString()} {currLabel}</span>
                </div>
                <div>
                  {tr('الهدف:', lang)} <span className="font-bold text-slate-700 dark:text-slate-300">{campaignToDelete.targetAmount?.toLocaleString()} {currLabel}</span>
                </div>
              </div>
            </div>

            {/* Danger Warning Note */}
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 space-y-1.5 text-start">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-900 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{tr('تحذير أمني وقانوني لا رجعة فيه', lang)}</span>
              </div>
              <p className="text-xs text-amber-800 dark:text-amber-300/90 leading-relaxed">
                {tr('سيتم حذف هذه الحملة وجميع سجلات التبرعات والمساهمات المرتبطة بها نهائياً من قاعدة البيانات، ولن تظهر بعد الآن في واجهة المتجر أو لوحة التحكم.', lang)}
              </p>
            </div>

            {/* Action Buttons */}
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                id="btn-cancel-delete-campaign"
                onClick={() => {
                  if (!isDeletingCampaign) setCampaignToDelete(null);
                }}
                disabled={isDeletingCampaign}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
              >
                {tr('إلغاء التراجع', lang)}
              </button>

              <button
                type="button"
                id="btn-confirm-delete-campaign"
                onClick={handleConfirmDeleteCampaign}
                disabled={isDeletingCampaign}
                className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm shadow-md shadow-rose-600/20 transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isDeletingCampaign ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>{tr('جاري الحذف...', lang)}</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>{tr('نعم، حذف نهائي', lang)}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          CONTRIBUTION DELETION CONFIRMATION MODAL (حذف سجل مساهمة تبرع)
          ========================================================================= */}
      {contribToDelete && (
        <div
          id="modal-delete-contrib-confirm"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn"
          dir={isRtl ? 'rtl' : 'ltr'}
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-5 animate-scaleUp">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-3 text-rose-600 dark:text-rose-400">
                <div className="p-2.5 rounded-2xl bg-rose-100 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900">
                  <Trash2 className="w-6 h-6 text-rose-600 dark:text-rose-400" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-white">
                    {tr('تأكيد حذف مساهمة التبرع', lang)}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr('خصم فوري من إجمالي الحملة', lang)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isDeletingContribution) setContribToDelete(null);
                }}
                disabled={isDeletingContribution}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex justify-between items-center text-sm font-bold">
                <span className="text-slate-600 dark:text-slate-400">{tr('المتبرع:', lang)}</span>
                <span className="text-slate-900 dark:text-white">{contribToDelete.donorName}</span>
              </div>
              <div className="flex justify-between items-center text-sm font-bold">
                <span className="text-slate-600 dark:text-slate-400">{tr('المبلغ:', lang)}</span>
                <span className="text-rose-600 dark:text-rose-400 font-black">{contribToDelete.amount.toLocaleString()} {currLabel}</span>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {tr('سيتم حذف سجل هذه المساهمة نهائياً وإعادة احتساب المبالغ المحصلة في الحملة تلقائياً.', lang)}
            </p>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                id="btn-cancel-delete-contribution"
                onClick={() => {
                  if (!isDeletingContribution) setContribToDelete(null);
                }}
                disabled={isDeletingContribution}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
              >
                {tr('إلغاء', lang)}
              </button>

              <button
                type="button"
                id="btn-confirm-delete-contribution"
                onClick={handleConfirmDeleteContribution}
                disabled={isDeletingContribution}
                className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm shadow-md shadow-rose-600/20 transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isDeletingContribution ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>{tr('جاري الحذف...', lang)}</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>{tr('تأكيد الحذف', lang)}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== MODAL: CAMPAIGN VIDEO PREVIEW ===================== */}
      {previewVideoCampaign && previewVideoCampaign.videoUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fadeIn" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="relative w-full max-w-3xl bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden my-auto flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="bg-gradient-to-r from-slate-900 to-slate-800 text-white p-4 sm:p-5 flex items-center justify-between border-b border-slate-700">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-600/20 text-rose-400 border border-rose-500/30 flex items-center justify-center shrink-0">
                  <Video className="w-5 h-5 text-rose-500" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                      {tr('معاينة الفيديو التعريفي', lang)}
                    </span>
                    <span className="text-xs text-slate-400">{tr('حملات التبرع', lang)}</span>
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-white line-clamp-1 mt-0.5">
                    {previewVideoCampaign.title}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewVideoCampaign(null)}
                className="p-2 rounded-full hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
                aria-label={tr('إغلاق', lang)}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Video Player Container */}
            <div className="p-3 sm:p-6 bg-slate-950 overflow-y-auto">
              <div className="rounded-2xl overflow-hidden shadow-2xl border border-slate-800 bg-black">
                <VideoPlayer
                  url={previewVideoCampaign.videoUrl}
                  title={previewVideoCampaign.title}
                  aspectRatio="video"
                  showPlatformBadge={true}
                  autoPlay={true}
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span>{tr('المشروع المستهدف:', lang)}</span>
                <strong className="text-slate-900 dark:text-white">{previewVideoCampaign.targetProject}</strong>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const c = previewVideoCampaign;
                    setPreviewVideoCampaign(null);
                    openEditModal(c);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-200 font-bold transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>{tr('تعديل رابط الفيديو أو بيانات الحملة', lang)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewVideoCampaign(null)}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-colors cursor-pointer"
                >
                  {tr('إغلاق', lang)}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== MODAL: PAYMENT PROOF IMAGE PREVIEW ===================== */}
      {previewProofContribution && (previewProofContribution.proofImageUrl || previewProofContribution.receiptUrl) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fadeIn"
          dir={isRtl ? 'rtl' : 'ltr'}
          onClick={() => setPreviewProofContribution(null)}
        >
          <div
            className="relative w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden my-auto flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="bg-gradient-to-l from-emerald-800 to-teal-800 text-white p-4 sm:p-5 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
                  <Receipt className="w-5 h-5 text-amber-300" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-white">
                    {tr('مراجعة إثبات الدفع (التحويل البنكي)', lang)}
                  </h3>
                  <p className="text-xs text-emerald-100 mt-0.5">
                    {tr('المتبرع:', lang)} {previewProofContribution.isAnonymous ? tr('فاعل خير', lang) : previewProofContribution.donorName} — {tr('المبلغ:', lang)}{' '}
                    <SmartAmount
                      amount={previewProofContribution.amount}
                      baseCurrencyCode={assocCurrency.code}
                      layout="inline"
                      primaryClassName="font-bold text-white"
                      secondaryClassName="text-emerald-200"
                    />
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewProofContribution(null)}
                className="p-2 rounded-full hover:bg-white/15 text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Image Preview Container */}
            <div className="p-4 sm:p-6 bg-slate-950 overflow-y-auto flex-1 flex flex-col items-center justify-center">
              <img
                src={previewProofContribution.proofImageUrl || previewProofContribution.receiptUrl}
                alt={tr('إثبات التحويل البنكي', lang)}
                className="max-h-[60vh] w-auto object-contain rounded-2xl border border-slate-800 shadow-lg mx-auto"
              />
            </div>

            {/* Details & Footer */}
            <div className="p-4 bg-slate-50 dark:bg-slate-800/90 border-t border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
                <span>
                  {tr('الحملة:', lang)} <strong className="text-slate-900 dark:text-white">{previewProofContribution.campaignTitle}</strong>
                </span>
                <span>•</span>
                <span>
                  {tr('التاريخ:', lang)} <strong className="font-mono text-slate-900 dark:text-white">{previewProofContribution.date}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <a
                  href={previewProofContribution.proofImageUrl || previewProofContribution.receiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  download={`proof-${previewProofContribution.id}.jpg`}
                  className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-200 font-bold transition-colors flex items-center gap-1.5"
                >
                  <FileDown className="w-4 h-4" />
                  <span>{tr('تحميل الصورة', lang)}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewProofContribution(null)}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-colors cursor-pointer"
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
