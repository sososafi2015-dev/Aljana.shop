import {
  getStoredCampaigns,
  saveCampaigns,
  getStoredCampaignContributions,
  saveCampaignContributions,
  getStoredContributionTypes,
  saveContributionTypes,
  getStoredDonationPresets,
  saveDonationPresets,
  recalculateCampaignsFromContributions,
  getActiveTenantIdFromStorage,
  recordDeletedCampaignId,
  getDeletedCampaignIds,
  getStoredSettings,
} from '../storage';
import { resolveAssociationCurrency } from '../utils/currencyEngine';
import {
  saveGlobalContributionTypes,
  saveGlobalContributionTypesToServer,
} from '../contributionTypesStorage';
import type {
  DonationCampaign,
  CampaignContribution,
  ContributionTypeConfig,
  CurrentAdminSession,
  CampaignStatus,
} from '../types';
import { firestoreSyncService } from '../services/firestoreSyncService';
import { getEffectiveAuthTokenForTenant } from '../authSessionClient';
import { isPaidCompletedContribution } from '../utils/paymentStatus';
import { getFirebaseIdTokenHeader } from '../firebase';
import {
  extractRecordTimestampMs,
  getLocalMutationTimestamp,
  recordLocalMutationTimestamp,
} from '../utils/mediaPersistenceGuard';
import { dedupeInFlight } from '../utils/cacheSyncManager';

function normalizeCampaignTenant(tenantId?: string | null): string {
  const raw = (tenantId || '').trim();
  if (!raw || raw === 'portal') return 'tenant_nour';
  return raw;
}

function getAdminHeader(session: CurrentAdminSession | null | undefined, tenantId?: string): Record<string, string> {
  const activeTenant = normalizeCampaignTenant(tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage());
  const headers: Record<string, string> = {
    'x-tenant-id': activeTenant,
  };
  const token = getEffectiveAuthTokenForTenant(activeTenant);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function getAdminWriteHeaders(
  session: CurrentAdminSession | null | undefined,
  tenantId?: string
): Promise<Record<string, string>> {
  const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  return {
    ...getAdminHeader(session, tenantId),
    ...firebaseHeaders,
  };
}

/**
 * Fetch all campaigns and contribution types
 */
export async function apiFetchCampaigns(tenantId?: string): Promise<{
  campaigns: DonationCampaign[];
  contributionTypes: ContributionTypeConfig[];
}> {
  const currentTenant = normalizeCampaignTenant(tenantId || getActiveTenantIdFromStorage());
  return dedupeInFlight(`campaigns:${currentTenant}`, async () => {
    const deletedIds = new Set(getDeletedCampaignIds(currentTenant));
    let activeTypes: ContributionTypeConfig[] = getStoredContributionTypes(currentTenant);
    let serverRespondedOk = false;
    let firestoreRespondedOk = false;

    const [serverCampaigns, fsCampaigns] = await Promise.all([
      (async () => {
        try {
          const res = await fetch(`/api/campaigns?tenantId=${encodeURIComponent(currentTenant)}&_t=${Date.now()}`, {
            cache: 'no-store',
            headers: {
              'Accept': 'application/json',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
              'x-tenant-id': currentTenant,
            },
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data?.deletedCampaignIds)) {
              for (const delId of data.deletedCampaignIds) {
                if (delId) {
                  deletedIds.add(String(delId));
                  recordDeletedCampaignId(String(delId), currentTenant);
                }
              }
            }
            if (data.success && Array.isArray(data.campaigns)) {
              serverRespondedOk = true;
              if (Array.isArray(data.contributionTypes)) {
                const filteredTypes = data.contributionTypes.filter((t: any) => !t.isDeleted);
                saveContributionTypes(filteredTypes, currentTenant);
                activeTypes = filteredTypes;
              }
              return data.campaigns.filter((c: any) => c && c.id && !deletedIds.has(c.id)) as DonationCampaign[];
            }
          }
        } catch (err) {
          console.warn('[CampaignsAPI] Server fetch warning:', err);
        }
        return [] as DonationCampaign[];
      })(),
      firestoreSyncService
        .fetchCampaignsFromFirestore(currentTenant)
        .then((list) => {
          firestoreRespondedOk = true;
          return (list || []).filter((c: any) => c && c.id && !deletedIds.has(c.id));
        })
        .catch(() => [] as DonationCampaign[]),
    ]);

    const localCached = getStoredCampaigns(currentTenant).filter((c) => c && c.id && !deletedIds.has(c.id));
    const localGuardTs = getLocalMutationTimestamp(`tenant:${currentTenant}:campaigns`);

    if (serverCampaigns.length > 0 || fsCampaigns.length > 0 || serverRespondedOk || firestoreRespondedOk) {
      const byId = new Map<string, DonationCampaign>();
      for (const sc of serverCampaigns) {
        byId.set(sc.id, sc);
      }
      for (const fc of fsCampaigns) {
        const existing = byId.get(fc.id);
        if (!existing) {
          byId.set(fc.id, fc);
        } else {
          const fsTs = extractRecordTimestampMs(fc);
          const svTs = extractRecordTimestampMs(existing);
          if (fsTs > 0 && fsTs > svTs) {
            byId.set(fc.id, { ...existing, ...fc });
          }
        }
      }
      // Only protect a strictly newer local save during the short post-write grace window (20s TTL)
      if (localGuardTs > 0) {
        for (const lc of localCached) {
          const remote = byId.get(lc.id);
          const lcTs = extractRecordTimestampMs(lc);
          const remoteTs = remote ? extractRecordTimestampMs(remote) : 0;
          if (lcTs >= localGuardTs - 500 && lcTs > remoteTs + 500) {
            byId.set(lc.id, remote ? { ...remote, ...lc } : lc);
          }
        }
      }

      const mergedCampaigns = Array.from(byId.values());
      saveCampaigns(mergedCampaigns, currentTenant, false);
      return {
        campaigns: mergedCampaigns,
        contributionTypes: activeTypes,
      };
    }

    // Only fall back to local cache when BOTH server and Firestore were unreachable (offline)
    return {
      campaigns: localCached,
      contributionTypes: activeTypes,
    };
  });
}

/**
 * Create a new donation campaign
 */
export async function apiCreateCampaign(
  campaignData: Partial<DonationCampaign>,
  session: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; campaign?: DonationCampaign; error?: string }> {
  const activeTenant = normalizeCampaignTenant(
    tenantId || (campaignData as any).tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage()
  );
  const cleanVideoUrl = (campaignData.videoUrl || '').trim() || undefined;
  const nowIso = new Date().toISOString();

  const payload: Partial<DonationCampaign> = {
    ...campaignData,
    videoUrl: cleanVideoUrl,
    tenantId: activeTenant,
    associationId: activeTenant,
    updatedAt: nowIso,
  };

  try {
    const res = await fetch(`/api/campaigns?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (res.ok && data.success && data.campaign && data.cloudPersisted !== false) {
      const current = getStoredCampaigns(activeTenant);
      const updated = [data.campaign, ...current.filter((c) => c.id !== data.campaign.id)];
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, data.campaign.updatedAt || Date.now());
      saveCampaigns(updated, activeTenant, false);
      // Synchronize directly with Firestore for immediate multi-client and refresh persistence
      await firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant)).catch(() => {});
      return { success: true, campaign: data.campaign };
    }
    return { success: false, error: data.error || 'فشل حفظ وإضافة الحملة في قاعدة البيانات السحابية.' };
  } catch (err: any) {
    console.warn('[CampaignsAPI] Server error creating campaign, attempting Firestore fallback:', err);
    try {
      const newCamp: DonationCampaign = {
        id: campaignData.id || `camp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        title: (campaignData.title || '').trim(),
        description: (campaignData.description || '').trim(),
        targetProject: (campaignData.targetProject || '').trim(),
        targetAmount: Number(campaignData.targetAmount) || 0,
        collectedAmount: Number(campaignData.collectedAmount) || 0,
        progressPercentage: Number(campaignData.progressPercentage) || 0,
        coverImage: campaignData.coverImage || 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
        videoUrl: cleanVideoUrl,
        startDate: campaignData.startDate || nowIso.slice(0, 10),
        endDate: campaignData.endDate || '',
        status: campaignData.status || 'active',
        allowOverfunding: campaignData.allowOverfunding ?? true,
        isVisibleOnStore: campaignData.isVisibleOnStore !== false,
        createdAt: nowIso,
        updatedAt: nowIso,
        tenantId: activeTenant,
        associationId: activeTenant,
      };
      const current = getStoredCampaigns(activeTenant);
      const updated = [newCamp, ...current.filter((c) => c.id !== newCamp.id)];
      const fsOk = await firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant));
      if (fsOk) {
        saveCampaigns(updated, activeTenant, false);
        return { success: true, campaign: newCamp };
      }
    } catch (fsErr) {
      console.error('[CampaignsAPI] Firestore fallback write also failed:', fsErr);
    }
    return {
      success: false,
      error: 'تعذر حفظ الحملة بشكل دائم على الخادم أو قاعدة بيانات Firebase. يرجى إعادة المحاولة.',
    };
  }
}

/**
 * Toggle or update campaign visibility on store storefront (ON / OFF)
 */
export async function apiToggleCampaignVisibility(
  campaignId: string,
  session: CurrentAdminSession | null,
  explicitVisibility?: boolean,
  tenantId?: string
): Promise<{ success: boolean; campaign?: DonationCampaign; message?: string; error?: string }> {
  const activeTenant = normalizeCampaignTenant(tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage());
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/visibility?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
      body: JSON.stringify(
        explicitVisibility !== undefined ? { isVisibleOnStore: explicitVisibility, tenantId: activeTenant } : { tenantId: activeTenant }
      ),
    });

    const data = await res.json();
    if (res.ok && data.success && data.campaign && data.cloudPersisted !== false) {
      const current = getStoredCampaigns(activeTenant);
      const updated = current.map((c) => (c.id === campaignId ? data.campaign : c));
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, data.campaign.updatedAt || Date.now());
      saveCampaigns(updated, activeTenant, false);
      await firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant)).catch(() => {});
      return { success: true, campaign: data.campaign, message: data.message };
    }
    return { success: false, error: data.error || 'فشل تعديل ظهور الحملة على المتجر' };
  } catch (err) {
    console.error('[CampaignsAPI] Failed to toggle campaign visibility:', err);
    return {
      success: false,
      error: 'تعذر حفظ تغيير ظهور الحملة في قاعدة البيانات السحابية. يرجى التحقق من الاتصال وإعادة المحاولة.',
    };
  }
}

/**
 * Update an existing campaign
 */
export async function apiUpdateCampaign(
  campaignId: string,
  campaignData: Partial<DonationCampaign> & { clearVideo?: boolean },
  session: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; campaign?: DonationCampaign; error?: string }> {
  const activeTenant = normalizeCampaignTenant(
    tenantId || (campaignData as any).tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage()
  );
  const cleanVideoUrl =
    campaignData.videoUrl !== undefined
      ? (typeof campaignData.videoUrl === 'string' && campaignData.videoUrl.trim() ? campaignData.videoUrl.trim() : null)
      : undefined;
  const nowIso = new Date().toISOString();

  const payload: Partial<DonationCampaign> & { clearVideo?: boolean } = {
    ...campaignData,
    ...(cleanVideoUrl !== undefined ? { videoUrl: cleanVideoUrl as any } : {}),
    ...(campaignData.clearVideo !== undefined ? { clearVideo: campaignData.clearVideo } : {}),
    tenantId: activeTenant,
    associationId: activeTenant,
    updatedAt: nowIso,
  };

  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (res.ok && data.success && data.campaign && data.cloudPersisted !== false) {
      const current = getStoredCampaigns(activeTenant);
      const existsInCurrent = current.some((c) => c.id === campaignId);
      const updated = existsInCurrent
        ? current.map((c) => (c.id === campaignId ? data.campaign : c))
        : [data.campaign, ...current];
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, data.campaign.updatedAt || Date.now());
      saveCampaigns(updated, activeTenant, false);
      // Synchronize directly with Firestore for permanent persistence
      await firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant)).catch(() => {});
      return { success: true, campaign: data.campaign };
    }
    return { success: false, error: data.error || 'فشل تحديث بيانات الحملة في قاعدة البيانات السحابية.' };
  } catch (err: any) {
    console.warn('[CampaignsAPI] Server error updating campaign, attempting Firestore fallback:', err);
    try {
      const current = getStoredCampaigns(activeTenant);
      const updated = current.map((c) => {
        if (c.id === campaignId) {
          const nextCamp: DonationCampaign = {
            ...c,
            ...campaignData,
            coverImage:
              campaignData.coverImage && campaignData.coverImage.trim()
                ? campaignData.coverImage.trim()
                : c.coverImage,
            videoUrl:
              cleanVideoUrl !== undefined
                ? (cleanVideoUrl ? cleanVideoUrl : undefined)
                : c.videoUrl,
            tenantId: activeTenant,
            associationId: activeTenant,
            updatedAt: nowIso,
          };
          delete (nextCamp as any).clearVideo;
          return nextCamp;
        }
        return c;
      });
      const fsOk = await firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant));
      if (fsOk) {
        saveCampaigns(updated, activeTenant, false);
        const updatedCamp = updated.find((c) => c.id === campaignId);
        return { success: true, campaign: updatedCamp };
      }
    } catch (fsErr) {
      console.error('[CampaignsAPI] Firestore fallback write failed:', fsErr);
    }
    return {
      success: false,
      error: 'تعذر حفظ التعديلات بشكل دائم على الخادم أو قاعدة بيانات Firebase. يرجى إعادة المحاولة.',
    };
  }
}

/**
 * Toggle or update campaign status (active / paused / completed)
 */
export async function apiToggleCampaignStatus(
  campaignId: string,
  status: CampaignStatus,
  session: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; campaign?: DonationCampaign; error?: string }> {
  const activeTenant = tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/status?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
      body: JSON.stringify({ status, tenantId: activeTenant }),
    });

    const data = await res.json();
    if (res.ok && data.success && data.campaign && data.cloudPersisted !== false) {
      const current = getStoredCampaigns(activeTenant);
      const updated = current.map((c) => (c.id === campaignId ? data.campaign : c));
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, data.campaign.updatedAt || Date.now());
      saveCampaigns(updated, activeTenant, false);
      firestoreSyncService.syncCampaignsToFirestore(activeTenant, updated, getDeletedCampaignIds(activeTenant)).catch(() => {});
      return { success: true, campaign: data.campaign };
    }
    return { success: false, error: data.error || 'فشل تعديل حالة الحملة' };
  } catch (err) {
    console.error('[CampaignsAPI] Failed to toggle campaign status:', err);
    return {
      success: false,
      error: 'تعذر حفظ تغيير حالة الحملة في قاعدة البيانات السحابية. يرجى إعادة المحاولة.',
    };
  }
}

/**
 * Delete a campaign and its contributions
 */
export async function apiDeleteCampaign(
  campaignId: string,
  session: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  error?: string;
  campaigns?: DonationCampaign[];
  contributions?: CampaignContribution[];
}> {
  const activeTenant = normalizeCampaignTenant(tenantId || getActiveTenantIdFromStorage());
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'DELETE',
      cache: 'no-store',
      headers: {
        'Accept': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
    });

    if (!res.ok) {
      let errorMsg = 'تعذر حذف الحملة من الخادم.';
      try {
        const errorData = await res.json();
        if (errorData && errorData.error) {
          errorMsg = errorData.error;
        }
      } catch (e) {}
      return { success: false, error: errorMsg };
    }

    const data = await res.json().catch(() => null);
    if (data && data.success) {
      // Record tombstone locally & merge any server tombstones
      recordDeletedCampaignId(campaignId, activeTenant);
      if (Array.isArray(data.deletedCampaignIds)) {
        for (const delId of data.deletedCampaignIds) {
          if (delId) recordDeletedCampaignId(String(delId), activeTenant);
        }
      }
      const deletedIds = getDeletedCampaignIds(activeTenant);
      const deletedSet = new Set(deletedIds);
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, Date.now());

      const remainingCampaigns: DonationCampaign[] = (
        Array.isArray(data.campaigns) ? data.campaigns : getStoredCampaigns(activeTenant)
      ).filter((c: DonationCampaign) => c && c.id && c.id !== campaignId && !deletedSet.has(c.id));

      const remainingContributions: CampaignContribution[] = (
        Array.isArray(data.contributions) ? data.contributions : getStoredCampaignContributions(activeTenant)
      ).filter((c: CampaignContribution) => c && c.campaignId !== campaignId);

      // Update local caches directly (server already performed authoritative O(1) Firestore deletion + bundle update)
      saveCampaigns(remainingCampaigns, activeTenant, false);
      saveCampaignContributions(remainingContributions, activeTenant);

      // If server did not have cloud write capability, await direct client Firestore deletion + bundle tombstone
      if (data.cloudPersisted === false) {
        await firestoreSyncService
          .deleteCampaignFromFirestore(activeTenant, campaignId, remainingCampaigns, deletedIds)
          .catch(() => {});
      } else {
        firestoreSyncService
          .deleteCampaignFromFirestore(activeTenant, campaignId, remainingCampaigns, deletedIds)
          .catch(() => {});
      }

      return {
        success: true,
        campaigns: remainingCampaigns,
        contributions: remainingContributions,
      };
    }
    return { success: false, error: data?.error || 'فشل حذف الحملة من قاعدة البيانات.' };
  } catch (err: any) {
    console.error('[CampaignsAPI] Failed to delete campaign on backend:', err);
    return {
      success: false,
      error: 'فشل الاتصال بالخادم لحذف الحملة. لم يتم حذف الحملة منعاً لعدم تطابق البيانات.',
    };
  }
}

/**
 * Fetch contributions with filters
 */
export async function apiFetchContributions(params?: {
  campaignId?: string;
  typeId?: string;
  search?: string;
  tenantId?: string;
}): Promise<{
  contributions: CampaignContribution[];
  totalContributionsCount: number;
  totalAmountCollected: number;
}> {
  const activeTenant = params?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  try {
    const query = new URLSearchParams();
    if (params?.campaignId) query.set('campaignId', params.campaignId);
    if (params?.typeId) query.set('typeId', params.typeId);
    if (params?.search) query.set('search', params.search);
    if (activeTenant) query.set('tenantId', activeTenant);

    const res = await fetch(`/api/campaigns/contributions?${query.toString()}&_t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'x-tenant-id': activeTenant,
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.contributions)) {
        return {
          contributions: data.contributions,
          totalContributionsCount: data.totalContributionsCount ?? data.contributions.length,
          totalAmountCollected: data.totalAmountCollected ?? 0,
        };
      }
    }
  } catch (err) {
    console.warn('[CampaignsAPI] Server fetch contributions failed, checking Firestore fallback:', err);
  }

  let local: CampaignContribution[] = [];
  try {
    local = await firestoreSyncService.fetchCampaignContributionsFromFirestore(activeTenant);
  } catch {}
  if (!local || local.length === 0) {
    local = getStoredCampaignContributions(activeTenant);
  }
  if (params?.campaignId && params.campaignId !== 'all') {
    local = local.filter((c) => c.campaignId === params.campaignId);
  }
  if (params?.typeId && params.typeId !== 'all') {
    local = local.filter((c) => c.contributionTypeId === params.typeId);
  }
  if (params?.search) {
    const s = params.search.toLowerCase();
    local = local.filter(
      (c) =>
        c.donorName.toLowerCase().includes(s) ||
        c.campaignTitle.toLowerCase().includes(s) ||
        c.contributionTypeName.toLowerCase().includes(s)
    );
  }

  const totalAmount = local
    .filter((c) => isPaidCompletedContribution(c))
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  return {
    contributions: local,
    totalContributionsCount: local.length,
    totalAmountCollected: totalAmount,
  };
}

/**
 * Submit a donation/contribution
 */
export async function apiSubmitDonationContribution(payload: {
  campaignId: string;
  donorName: string;
  donorPhone?: string;
  isAnonymous?: boolean;
  contributionTypeId: string;
  amount: number;
  notes?: string;
  paymentMethod?: string;
  proofImageUrl?: string;
  receiptUrl?: string;
  tenantId?: string;
  associationId?: string;
  source?: 'public_donation' | 'admin_manual';
}): Promise<{
  success: boolean;
  message?: string;
  contribution?: CampaignContribution;
  campaign?: DonationCampaign;
  error?: string;
  tenantId?: string;
  associationId?: string;
}> {
  const targetTenant = payload.tenantId || payload.associationId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const cleanProofUrl = (payload.proofImageUrl || payload.receiptUrl || '').trim() || undefined;

  const storedTypes = getStoredContributionTypes(targetTenant);
  const resolvedType = storedTypes.find((t) => t.id === payload.contributionTypeId);
  const isFinancialContribution = resolvedType ? resolvedType.isFinancial !== false : true;

  if (isFinancialContribution && payload.source !== 'admin_manual') {
    const assocCurrency = resolveAssociationCurrency(getStoredSettings(targetTenant));
    const minErr =
      assocCurrency.code === 'MAD'
        ? 'الحد الأدنى لمبلغ التبرع هو 100 درهم'
        : `الحد الأدنى لمبلغ التبرع هو 100 ${assocCurrency.nameAr}`;
    const rawAmount: unknown = payload.amount;
    const isEmptyValue =
      rawAmount === undefined ||
      rawAmount === null ||
      (typeof rawAmount === 'string' && rawAmount.trim() === '');
    const numericAmount = Number(rawAmount);
    if (isEmptyValue || !Number.isFinite(numericAmount) || numericAmount < 100) {
      return {
        success: false,
        error: minErr,
      };
    }
  }

  try {
    const res = await fetch(`/api/campaigns/contributions?tenantId=${encodeURIComponent(targetTenant)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': targetTenant,
      },
      body: JSON.stringify({
        ...payload,
        proofImageUrl: cleanProofUrl,
        receiptUrl: cleanProofUrl,
        tenantId: targetTenant,
        associationId: targetTenant,
      }),
    });

    const data = await res.json();
    if (data.success && data.contribution) {
      const resolvedTenant = data.tenantId || data.associationId || targetTenant;
      const taggedContribution: CampaignContribution = {
        ...data.contribution,
        proofImageUrl: data.contribution.proofImageUrl || data.contribution.receiptUrl || cleanProofUrl,
        receiptUrl: data.contribution.receiptUrl || data.contribution.proofImageUrl || cleanProofUrl,
        tenantId: resolvedTenant,
        associationId: resolvedTenant,
      };

      // Synchronize in local storage immediately for the beneficiary association
      const currentContribs = getStoredCampaignContributions(resolvedTenant);
      const updatedContribs = [taggedContribution, ...currentContribs.filter((c) => c.id !== taggedContribution.id)];
      saveCampaignContributions(updatedContribs, resolvedTenant);

      const currentCampaigns = getStoredCampaigns(resolvedTenant);
      const updatedCampaigns = recalculateCampaignsFromContributions(currentCampaigns, updatedContribs);
      saveCampaigns(updatedCampaigns, resolvedTenant);

      return {
        success: true,
        message: data.message,
        contribution: taggedContribution,
        campaign: data.campaign || updatedCampaigns.find((c) => c.id === payload.campaignId),
        tenantId: resolvedTenant,
        associationId: resolvedTenant,
      };
    }
    return {
      success: false,
      error: data.error || 'تعذر إتمام عملية التبرع، يرجى المحاولة مرة أخرى.',
    };
  } catch (err: any) {
    console.warn('[CampaignsAPI] Offline submission fallback:', err);
    const campaigns = getStoredCampaigns(targetTenant);
    let campaign = campaigns.find((c) => c.id === payload.campaignId);
    if (!campaign) {
      campaign = getStoredCampaigns('tenant_nour').find((c) => c.id === payload.campaignId);
    }
    if (!campaign) {
      return { success: false, error: 'حملة التبرع غير موجودة.' };
    }

    const types = getStoredContributionTypes(targetTenant);
    const matchedType = types.find((t) => t.id === payload.contributionTypeId) || {
      id: 'type-charity-donation',
      nameAr: 'تبرع ومساعدة خيرية',
      isFinancial: true,
    };

    const parsedAmount = Number(payload.amount);
    if (matchedType.isFinancial) {
      const assocCurrency = resolveAssociationCurrency(getStoredSettings(targetTenant));
      const minErr =
        assocCurrency.code === 'MAD'
          ? 'الحد الأدنى لمبلغ التبرع هو 100 درهم'
          : `الحد الأدنى لمبلغ التبرع هو 100 ${assocCurrency.nameAr}`;
      if (payload.source === 'admin_manual') {
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
          return { success: false, error: 'يرجى إدخال مبلغ صحيح أكبر من صفر.' };
        }
      } else if (!Number.isFinite(parsedAmount) || parsedAmount < 100) {
        return { success: false, error: minErr };
      }
    }

    const now = new Date();
    const newContribution: CampaignContribution = {
      id: `cc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      campaignId: payload.campaignId,
      campaignTitle: campaign.title,
      donorName: payload.isAnonymous ? 'فاعل خير' : (payload.donorName || 'فاعل خير').trim(),
      donorPhone: payload.donorPhone || '',
      isAnonymous: !!payload.isAnonymous,
      contributionTypeId: matchedType.id,
      contributionTypeName: matchedType.nameAr,
      isFinancial: matchedType.isFinancial,
      amount: matchedType.isFinancial ? parsedAmount : 0,
      date: now.toISOString().slice(0, 10),
      time: now.toTimeString().slice(0, 8),
      createdAt: now.toISOString(),
      status: 'pending', // تلقائياً «قيد المراجعة» لعمليات التبرع الجديدة
      paymentMethod: (payload.paymentMethod as any) || 'bank_transfer',
      notes: payload.notes || '',
      proofImageUrl: cleanProofUrl,
      receiptUrl: cleanProofUrl,
      tenantId: targetTenant,
      associationId: targetTenant,
    };

    const currentContribs = getStoredCampaignContributions(targetTenant);
    const updatedContribs = [newContribution, ...currentContribs.filter((c) => c.id !== newContribution.id)];
    saveCampaignContributions(updatedContribs, targetTenant);

    const updatedCampaigns = recalculateCampaignsFromContributions(campaigns, updatedContribs);
    saveCampaigns(updatedCampaigns, targetTenant);

    const updatedCamp = updatedCampaigns.find((c) => c.id === payload.campaignId);

    return {
      success: true,
      message: 'تم تسجيل وتوثيق تبرعكم بنجاح! جزاكم الله خيراً.',
      contribution: newContribution,
      campaign: updatedCamp,
      tenantId: targetTenant,
      associationId: targetTenant,
    };
  }
}

/**
 * Delete a contribution
 */
export async function apiDeleteContribution(
  contributionId: string,
  session: CurrentAdminSession | null
): Promise<{ success: boolean; error?: string }> {
  const activeTenant = normalizeCampaignTenant((session as any)?.tenantId || getActiveTenantIdFromStorage());
  try {
    const res = await fetch(`/api/campaigns/contributions/${contributionId}?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'DELETE',
      headers: {
        ...(await getAdminWriteHeaders(session, activeTenant)),
      },
    });
    const data = await res.json();
    if (res.ok && data.success && data.cloudPersisted !== false) {
      const current = getStoredCampaignContributions(activeTenant);
      const updated = current.map((c) =>
        c.id === contributionId
          ? { ...c, status: 'unpaid' as const, isNegative: true, amountSign: '-' as const }
          : c
      );
      recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, Date.now());
      saveCampaignContributions(updated, activeTenant, true);
      firestoreSyncService.syncCampaignContributionsToFirestore(activeTenant, updated).catch(() => {});
      return { success: true };
    }
    return { success: false, error: data.error || 'فشل تحديث حالة المساهمة في قاعدة البيانات السحابية.' };
  } catch (err) {
    console.error('[CampaignsAPI] Failed to delete/void contribution:', err);
    return {
      success: false,
      error: 'تعذر الاتصال بالخادم لتحديث حالة المساهمة. يرجى إعادة المحاولة.',
    };
  }
}

/**
 * Save / update a contribution type
 */
export async function apiSaveContributionType(
  typeData: Partial<ContributionTypeConfig>,
  session: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; type?: ContributionTypeConfig; error?: string }> {
  const activeTenant = tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  try {
    const res = await fetch(`/api/campaigns/types?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
      body: JSON.stringify(typeData),
    });
    const data = await res.json();
    if (data.success && data.type) {
      const current = getStoredContributionTypes(activeTenant);
      const existingIdx = current.findIndex((t) => t.id === data.type.id);
      let updated: ContributionTypeConfig[];
      if (existingIdx >= 0) {
        updated = current.map((t) => (t.id === data.type.id ? data.type : t));
      } else {
        updated = [...current, data.type];
      }
      saveContributionTypes(updated, activeTenant);
      return { success: true, type: data.type };
    }
    return { success: false, error: data.error || 'فشل حفظ نوع المساهمة' };
  } catch (err) {
    const current = getStoredContributionTypes(activeTenant);
    const newType: ContributionTypeConfig = {
      id: typeData.id || `type-${Date.now()}`,
      nameAr: typeData.nameAr || 'نوع مساهمة جديد',
      nameFr: typeData.nameFr || '',
      nameEn: typeData.nameEn || '',
      isFinancial: typeData.isFinancial ?? true,
      isDefault: !!typeData.isDefault,
      enabled: typeData.enabled ?? true,
      descriptionAr: typeData.descriptionAr || '',
    };
    const existingIdx = current.findIndex((t) => t.id === newType.id);
    let updated: ContributionTypeConfig[];
    if (existingIdx >= 0) {
      updated = current.map((t) => (t.id === newType.id ? newType : t));
    } else {
      updated = [...current, newType];
    }
    saveContributionTypes(updated, activeTenant);
    return { success: true, type: newType };
  }
}

/**
 * Delete a contribution type
 */
export async function apiDeleteContributionType(
  typeId: string,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  isSoftDeleted?: boolean;
  types?: ContributionTypeConfig[];
}> {
  if (!typeId) {
    return { success: false, error: 'معرف نوع المساهمة غير صالح.' };
  }

  const activeTenant = tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const cleanId = String(typeId).trim();
  const localTypes = getStoredContributionTypes(activeTenant);
  const targetLocal = localTypes.find((t) => t.id === cleanId);

  // Guard: At least 1 active contribution type must remain in the system
  const activeLocalTypes = localTypes.filter((t) => !t.isDeleted);
  if (activeLocalTypes.length <= 1 && targetLocal && !targetLocal.isDeleted) {
    return {
      success: false,
      error: 'لا يمكن حذف هذا النوع. يجب توفر نوع مساهمة نشط واحد على الأقل في النظام لاستقبال التبرعات.',
    };
  }

  try {
    const res = await fetch(`/api/campaigns/types/${encodeURIComponent(cleanId)}?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'DELETE',
      headers: {
        'Accept': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data?.success) {
      const allServerTypes: ContributionTypeConfig[] = Array.isArray(data.types)
        ? data.types
        : localTypes.map((t) => (t.id === cleanId ? { ...t, isDeleted: true, enabled: false } : t));

      const activeServerTypes = allServerTypes.filter((t: any) => !t.isDeleted);
      saveGlobalContributionTypes(allServerTypes);
      saveContributionTypes(activeServerTypes, activeTenant);

      if (Array.isArray(data.contributions)) {
        saveCampaignContributions(data.contributions, activeTenant);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('transparency_records_updated', { detail: { tenantId: activeTenant } }));
      }

      return {
        success: true,
        message: data.message || 'تم حذف نوع المساهمة وتحديث العمليات المرتبطة به إلى «لم يتم الدفع» بنجاح.',
        isSoftDeleted: true,
        types: activeServerTypes,
      };
    }

    // If permission explicitly denied by server (401/403), return error to user
    if (res.status === 401 || res.status === 403) {
      return {
        success: false,
        error: data?.error || 'غير مصرح لك بحذف نوع المساهمة. يرجى التحقق من صلاحيات المسؤول.',
      };
    }

    // For any other server error (404, 500, etc.), fall back to local deletion to prevent UI blocking
    const storedContributions = getStoredCampaignContributions(activeTenant);
    const isLinked = storedContributions.some(
      (c) =>
        c.contributionTypeId === cleanId ||
        (targetLocal && c.contributionTypeName && c.contributionTypeName.trim() === targetLocal.nameAr.trim())
    );

    let updatedTypes: ContributionTypeConfig[];
    if (isLinked) {
      updatedTypes = localTypes.map((t) =>
        t.id === cleanId ? { ...t, isDeleted: true, enabled: false } : t
      );
    } else {
      updatedTypes = localTypes.filter((t) => t.id !== cleanId);
    }

    const remainingActive = updatedTypes.filter((t) => !t.isDeleted);
    if (targetLocal?.isDefault && remainingActive.length > 0 && !remainingActive.some((t) => t.isDefault)) {
      remainingActive[0] = { ...remainingActive[0], isDefault: true };
    }

    saveContributionTypes(remainingActive, activeTenant);

    return {
      success: true,
      isSoftDeleted: isLinked,
      message: isLinked
        ? `نوع المساهمة «${targetLocal?.nameAr || cleanId}» مستخدم في تبرعات سابقة، تم تعطيله وأرشفته لحفظ البيانات التاريخية.`
        : `تم حذف نوع المساهمة «${targetLocal?.nameAr || cleanId}» بنجاح.`,
      types: remainingActive,
    };
  } catch (err) {
    console.warn('[CampaignsAPI] Exception while deleting contribution type, falling back to local deletion:', err);
    const storedContributions = getStoredCampaignContributions(activeTenant);
    const isLinked = storedContributions.some(
      (c) =>
        c.contributionTypeId === cleanId ||
        (targetLocal && c.contributionTypeName && c.contributionTypeName.trim() === targetLocal.nameAr.trim())
    );

    let updatedTypes: ContributionTypeConfig[];
    if (isLinked) {
      updatedTypes = localTypes.map((t) =>
        t.id === cleanId ? { ...t, isDeleted: true, enabled: false } : t
      );
    } else {
      updatedTypes = localTypes.filter((t) => t.id !== cleanId);
    }

    const remainingActive = updatedTypes.filter((t) => !t.isDeleted);
    if (targetLocal?.isDefault && remainingActive.length > 0 && !remainingActive.some((t) => t.isDefault)) {
      remainingActive[0] = { ...remainingActive[0], isDefault: true };
    }

    saveContributionTypes(remainingActive, activeTenant);

    return {
      success: true,
      isSoftDeleted: isLinked,
      message: isLinked
        ? `نوع المساهمة «${targetLocal?.nameAr || cleanId}» مستخدم في تبرعات سابقة، تم تعطيله وأرشفته لحفظ البيانات التاريخية.`
        : `تم حذف نوع المساهمة «${targetLocal?.nameAr || cleanId}» بنجاح من النظام.`,
      types: remainingActive,
    };
  }
}

/**
 * Toggle contribution type enabled status
 */
export async function apiToggleContributionTypeStatus(
  typeId: string,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; type?: ContributionTypeConfig; error?: string }> {
  const activeTenant = tenantId || (session as any)?.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  try {
    const res = await fetch(`/api/campaigns/types/${typeId}/toggle?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'PATCH',
      headers: {
        ...(await getAdminWriteHeaders(session, activeTenant)),
        'x-tenant-id': activeTenant,
      },
    });
    const data = await res.json();
    if (data.success && data.type) {
      const current = getStoredContributionTypes(activeTenant).map((t) => (t.id === typeId ? data.type : t));
      saveContributionTypes(current, activeTenant);
      return { success: true, type: data.type };
    }
    return { success: false, error: data.error };
  } catch (err) {
    const current = getStoredContributionTypes(activeTenant);
    const updated = current.map((t) => (t.id === typeId ? { ...t, enabled: !t.enabled } : t));
    saveContributionTypes(updated, activeTenant);
    const target = updated.find((t) => t.id === typeId);
    return { success: true, type: target };
  }
}

/**
 * Fetch presets
 */
export async function apiFetchDonationPresets(): Promise<number[]> {
  try {
    const res = await fetch(`/api/campaigns/presets?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.presets)) {
        saveDonationPresets(data.presets);
        return data.presets;
      }
    }
  } catch (err) {
    console.warn('[CampaignsAPI] Failed to fetch presets, using local:', err);
  }
  return getStoredDonationPresets();
}

/**
 * Save presets
 */
export async function apiSaveDonationPresets(
  presets: number[],
  session?: CurrentAdminSession | null
): Promise<{ success: boolean; presets?: number[]; error?: string }> {
  try {
    const res = await fetch('/api/campaigns/presets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session)),
      },
      body: JSON.stringify({ presets }),
    });
    const data = await res.json();
    if (data.success && Array.isArray(data.presets)) {
      saveDonationPresets(data.presets);
      return { success: true, presets: data.presets };
    }
  } catch (err) {
    saveDonationPresets(presets);
    return { success: true, presets };
  }
  saveDonationPresets(presets);
  return { success: true, presets };
}

/**
 * Convenience unified campaigns API service object
 */
export const campaignsApi = {
  getCampaigns: async (tenantId?: string): Promise<DonationCampaign[]> => {
    const res = await apiFetchCampaigns(tenantId);
    return res.campaigns;
  },
  getContributions: async (campaignId?: string, tenantId?: string): Promise<CampaignContribution[]> => {
    const res = await apiFetchContributions(campaignId ? { campaignId, tenantId } : (tenantId ? { tenantId } : undefined));
    return res.contributions;
  },
  getContributionTypes: async (tenantId?: string): Promise<ContributionTypeConfig[]> => {
    try {
      const res = await fetch(`/api/contribution-types?_t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.types) && data.types.length > 0) {
          saveGlobalContributionTypes(data.types);
          return data.types;
        }
      }
    } catch {}
    const res = await apiFetchCampaigns(tenantId);
    return res.contributionTypes;
  },
  saveCampaigns: async (campaigns: DonationCampaign[], tenantId?: string) => {
    const activeTenant = normalizeCampaignTenant(tenantId || getActiveTenantIdFromStorage());
    const deletedIds = getDeletedCampaignIds(activeTenant);
    recordLocalMutationTimestamp(`tenant:${activeTenant}:campaigns`, Date.now());
    saveCampaigns(campaigns, activeTenant, false);
    const token = getEffectiveAuthTokenForTenant(activeTenant);
    if (token) {
      try {
        const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
        await fetch(`/api/campaigns/sync?tenantId=${encodeURIComponent(activeTenant)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': activeTenant,
            Authorization: `Bearer ${token}`,
            ...firebaseHeaders,
          },
          body: JSON.stringify({ campaigns, deletedCampaignIds: deletedIds, tenantId: activeTenant }),
        });
      } catch (e) {
        console.warn('[CampaignsAPI] Failed to sync campaigns to server:', e);
      }
    }
    // Also guarantee Firestore persistence
    await firestoreSyncService.syncCampaignsToFirestore(activeTenant, campaigns, deletedIds).catch((fsErr) => {
      console.warn('[CampaignsAPI] Firestore background sync notice:', fsErr);
    });
  },
  saveContributions: async (contributions: CampaignContribution[], tenantId?: string) => {
    const activeTenant = normalizeCampaignTenant(tenantId || getActiveTenantIdFromStorage());
    saveCampaignContributions(contributions, activeTenant);
    const token = getEffectiveAuthTokenForTenant(activeTenant);
    if (token) {
      try {
        const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
        await fetch(`/api/campaigns/sync?tenantId=${encodeURIComponent(activeTenant)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': activeTenant,
            Authorization: `Bearer ${token}`,
            ...firebaseHeaders,
          },
          body: JSON.stringify({ contributions, tenantId: activeTenant }),
        });
      } catch (e) {
        console.warn('[CampaignsAPI] Failed to sync contributions to server:', e);
      }
    }
    await firestoreSyncService.syncCampaignContributionsToFirestore(activeTenant, contributions).catch((fsErr) => {
      console.warn('[CampaignsAPI] Firestore background contributions sync notice:', fsErr);
    });
  },
  saveContributionTypes: async (types: ContributionTypeConfig[], tenantId?: string) => {
    const activeTenant = normalizeCampaignTenant(tenantId || getActiveTenantIdFromStorage());
    saveContributionTypes(types, activeTenant);
    return saveGlobalContributionTypesToServer(types);
  },
  saveContributionTypesToServer: async (types: ContributionTypeConfig[]) => {
    return saveGlobalContributionTypesToServer(types);
  },
  createCampaign: apiCreateCampaign,
  updateCampaign: apiUpdateCampaign,
  deleteCampaign: apiDeleteCampaign,
  submitContribution: apiSubmitDonationContribution,
};

