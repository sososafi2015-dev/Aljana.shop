import type { AssociationSettings } from '../types';
import { firestoreSyncService } from '../services/firestoreSyncService';
import { normalizeAssociationDomains } from '../utils/associationDomains';
import { getEffectiveAuthTokenForTenant, setTenantAuthToken } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';
import { dedupeInFlight, extractAuthoritativeTimestampMs } from '../utils/cacheSyncManager';
import { recordLocalMutationTimestamp } from '../utils/mediaPersistenceGuard';

export interface SettingsApiResponse {
  success: boolean;
  cloudPersisted?: boolean;
  settings?: AssociationSettings;
  message?: string;
  error?: string;
  authToken?: string;
  passwordUpdated?: boolean;
  usernameUpdated?: boolean;
  credentialsUpdated?: boolean;
  firebaseAuthSynced?: boolean;
  credentialsUpdatedAt?: string;
}

export interface ChangeTenantPasswordResponse {
  success: boolean;
  tenantId?: string;
  passwordUpdated?: boolean;
  firebaseAuthSynced?: boolean;
  credentialsUpdatedAt?: string;
  authToken?: string;
  message?: string;
  error?: string;
}

export interface SettingsWithMeta {
  settings: AssociationSettings;
  lastUpdated?: string;
}

export async function apiFetchSettingsWithMeta(tenantId?: string): Promise<SettingsWithMeta | null> {
  const activeTenant = tenantId || 'tenant_nour';
  return dedupeInFlight(`settings:${activeTenant}`, async () => {
    try {
      const [res, firestoreSettings] = await Promise.all([
        fetch(`/api/settings?tenantId=${encodeURIComponent(activeTenant)}&force=true&ts=${Date.now()}`, {
          headers: {
            'Accept': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'x-tenant-id': activeTenant,
          },
          cache: 'no-store',
        }).catch(() => null),
        firestoreSyncService.fetchSettingsFromFirestore(activeTenant).catch(() => null),
      ]);

      if (res && res.ok) {
        const data = await res.json();
        if (data.success && data.settings) {
          const serverTs = Math.max(
            extractAuthoritativeTimestampMs(data.lastUpdated),
            extractAuthoritativeTimestampMs(data.settings)
          );
          const fbTs = extractAuthoritativeTimestampMs(firestoreSettings);

          if (firestoreSettings && fbTs > 0 && fbTs > serverTs) {
            const merged = { ...data.settings, ...firestoreSettings };
            merged.ribBank =
              (firestoreSettings.ribBank && String(firestoreSettings.ribBank).trim()) ||
              (data.settings.ribBank && String(data.settings.ribBank).trim()) ||
              '011 780 0000 123456789012 45';
            merged.ibanBank =
              (firestoreSettings as any).ibanBank !== undefined
                ? String((firestoreSettings as any).ibanBank ?? '').trim()
                : (data.settings as any).ibanBank !== undefined
                  ? String((data.settings as any).ibanBank ?? '').trim()
                  : '';
            merged.bankName =
              (firestoreSettings.bankName && String(firestoreSettings.bankName).trim()) ||
              (data.settings.bankName && String(data.settings.bankName).trim()) ||
              'التجاري وفا بنك / Attijariwafa Bank';
            merged.adminUsername =
              (firestoreSettings.adminUsername && String(firestoreSettings.adminUsername).trim()) ||
              (data.settings.adminUsername && String(data.settings.adminUsername).trim()) ||
              '';
            merged.associationDomains = normalizeAssociationDomains(
              firestoreSettings.associationDomains ?? data.settings.associationDomains
            );
            return {
              settings: merged,
              lastUpdated:
                (firestoreSettings as any)._updatedAt ||
                (fbTs > 0 ? new Date(fbTs).toISOString() : data.lastUpdated),
            };
          }

          const safeServerSettings = {
            ...data.settings,
            ribBank:
              (data.settings.ribBank && String(data.settings.ribBank).trim()) ||
              (firestoreSettings?.ribBank && String(firestoreSettings.ribBank).trim()) ||
              '011 780 0000 123456789012 45',
            ibanBank:
              (data.settings as any).ibanBank !== undefined
                ? String((data.settings as any).ibanBank ?? '').trim()
                : (firestoreSettings as any)?.ibanBank !== undefined
                  ? String((firestoreSettings as any).ibanBank ?? '').trim()
                  : '',
            bankName:
              (data.settings.bankName && String(data.settings.bankName).trim()) ||
              (firestoreSettings?.bankName && String(firestoreSettings.bankName).trim()) ||
              'التجاري وفا بنك / Attijariwafa Bank',
            adminUsername:
              (data.settings.adminUsername && String(data.settings.adminUsername).trim()) ||
              (firestoreSettings?.adminUsername && String(firestoreSettings.adminUsername).trim()) ||
              '',
            associationDomains: normalizeAssociationDomains(
              data.settings.associationDomains ?? firestoreSettings?.associationDomains
            ),
          };
          return {
            settings: safeServerSettings,
            lastUpdated: data.lastUpdated,
          };
        }
      }

      if (firestoreSettings) {
        const fbTs = extractAuthoritativeTimestampMs(firestoreSettings);
        return {
          settings: {
            ...firestoreSettings,
            ribBank: (firestoreSettings.ribBank && String(firestoreSettings.ribBank).trim()) || '011 780 0000 123456789012 45',
            ibanBank:
              (firestoreSettings as any).ibanBank !== undefined
                ? String((firestoreSettings as any).ibanBank ?? '').trim()
                : '',
            bankName: (firestoreSettings.bankName && String(firestoreSettings.bankName).trim()) || 'التجاري وفا بنك / Attijariwafa Bank',
            associationDomains: normalizeAssociationDomains(firestoreSettings.associationDomains),
          },
          lastUpdated: (firestoreSettings as any)._updatedAt || (fbTs > 0 ? new Date(fbTs).toISOString() : undefined),
        };
      }

      return null;
    } catch (err) {
      console.warn('[SettingsApi] Could not fetch settings from server, relying on local storage fallback:', err);
      return null;
    }
  });
}

export async function apiFetchSettings(tenantId?: string): Promise<AssociationSettings | null> {
  const result = await apiFetchSettingsWithMeta(tenantId);
  return result ? result.settings : null;
}

export async function apiSyncSettings(
  settings: AssociationSettings,
  adminSession?: any,
  tenantId?: string
): Promise<SettingsApiResponse> {
  const activeTenant = tenantId || 'tenant_nour';

  try {
    const token = getEffectiveAuthTokenForTenant(activeTenant);
    const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': activeTenant,
      ...firebaseHeaders,
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`/api/settings?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ settings, tenantId: activeTenant }),
    });

    const data: SettingsApiResponse = await res.json().catch(() => ({
      success: false,
      error: 'استجابة غير صالحة من الخادم أثناء حفظ الإعدادات.',
    }));
    if (res.ok && data?.success) {
      if (data.authToken && typeof data.authToken === 'string') {
        setTenantAuthToken(activeTenant, data.authToken);
      }
      recordLocalMutationTimestamp(
        `tenant:${activeTenant}:settings`,
        (data.settings as any)?._updatedAt || (data.settings as any)?.updatedAt || Date.now()
      );
      if (data.cloudPersisted === false && data.settings) {
        const clientOk = await firestoreSyncService.saveSettingsToFirestore(activeTenant, data.settings).catch(() => false);
        if (clientOk) {
          data.cloudPersisted = true;
        }
      }
      return data;
    }
    return {
      ...data,
      success: false,
      error: data?.error || 'تعذر حفظ إعدادات الجمعية في قاعدة البيانات السحابية. يرجى إعادة المحاولة.',
    };
  } catch (err: any) {
    console.error('[SettingsApi] Error syncing settings to server:', err);
    return {
      success: false,
      error: err.message || 'فشل الاتصال بالخادم لحفظ الإعدادات',
    };
  }
}

/**
 * Dedicated API call to change an association admin's password in Firebase Authentication
 * and refresh the active admin session token immediately.
 */
export async function apiChangeTenantPassword(params: {
  tenantId?: string;
  newPassword: string;
  confirmPassword?: string;
  currentPassword?: string;
}): Promise<ChangeTenantPasswordResponse> {
  const activeTenant = params.tenantId || 'tenant_nour';

  try {
    const token = getEffectiveAuthTokenForTenant(activeTenant);
    const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': activeTenant,
      ...firebaseHeaders,
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`/api/settings/change-password?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tenantId: activeTenant,
        newPassword: params.newPassword,
        ...(params.confirmPassword !== undefined ? { confirmPassword: params.confirmPassword } : {}),
        ...(params.currentPassword ? { currentPassword: params.currentPassword } : {}),
      }),
    });

    const data: ChangeTenantPasswordResponse = await res.json().catch(() => ({
      success: false,
      error: 'استجابة غير صالحة من الخادم أثناء تحديث كلمة المرور.',
    }));

    if (res.ok && data?.success) {
      if (data.authToken && typeof data.authToken === 'string') {
        setTenantAuthToken(activeTenant, data.authToken);
      }
      return data;
    }

    return {
      success: false,
      error: data?.error || 'تعذر تحديث كلمة المرور. يرجى التحقق من الصلاحيات والمحاولة مرة أخرى.',
    };
  } catch (err: any) {
    console.error('[SettingsApi] Error changing association password:', err);
    return {
      success: false,
      error: err?.message || 'تعذر الاتصال بالخادم لتحديث كلمة المرور.',
    };
  }
}


