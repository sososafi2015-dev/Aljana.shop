import type { AssociationSettings } from '../types';
import { firestoreSyncService } from '../services/firestoreSyncService';
import { normalizeAssociationDomains } from '../utils/associationDomains';
import { getEffectiveAuthTokenForTenant } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';
import { dedupeInFlight, extractAuthoritativeTimestampMs } from '../utils/cacheSyncManager';

export interface SettingsApiResponse {
  success: boolean;
  settings?: AssociationSettings;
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

          if (firestoreSettings && fbTs > 0 && fbTs >= serverTs) {
            const merged = { ...data.settings, ...firestoreSettings };
            merged.ribBank =
              (firestoreSettings.ribBank && String(firestoreSettings.ribBank).trim()) ||
              (data.settings.ribBank && String(data.settings.ribBank).trim()) ||
              '011 780 0000 123456789012 45';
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

    const data = await res.json();
    if (res.ok && data?.success && data?.settings) {
      await firestoreSyncService.saveSettingsToFirestore(activeTenant, data.settings).catch(() => false);
    }
    return data;
  } catch (err: any) {
    console.error('[SettingsApi] Error syncing settings to server:', err);
    return {
      success: false,
      error: err.message || 'فشل الاتصال بالخادم لحفظ الإعدادات',
    };
  }
}

