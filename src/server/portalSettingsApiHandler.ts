import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { PlatformPortalSettings, WatchVideosSectionColorSettings } from '../types';
import { writeJsonFileAtomicSync, readLargeJsonBody } from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  persistFileToCloudFirestore,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForDoc,
} from './firebaseServerStorage';
import {
  sendSecureJson,
  requirePlatformAdmin,
  stripSecretsDeep,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import {
  readAllVaultFileCandidates,
  writeVaultFileWithPersistentMirror,
  getPersistentMirrorDirs,
} from './persistentSecretsVault';
import { singleflight, sendCachedPublicJson } from './concurrencyEngine';

export const DEFAULT_DONATIONS_COVER_IMAGE = '/donations-cover.jpg';
export const DEFAULT_DONATIONS_COVER_OPACITY = 85;

export const DEFAULT_WATCH_VIDEOS_COVER_IMAGE =
  'https://images.unsplash.com/photo-1551434678-e076c223a692?auto=format&fit=crop&w=1400&q=80';

export const DEFAULT_WATCH_VIDEOS_COLORS: WatchVideosSectionColorSettings = {
  titleBgColor: '#064e3b',
  badgeBgColor: '#065f46',
  badgeTextColor: '#a7f3d0',
  outerSectionBgColor: '#f8fafc',
  cardBgColor: '#022c22',
  cardSecondaryBgColor: '#064e3b',
  cardBorderColor: '#059669',
  coverImageUrl: DEFAULT_WATCH_VIDEOS_COVER_IMAGE,
  coverOverlayOpacity: 88,
  mainTitleColor: '#ffffff',
  subtitleColor: '#ecfdf5',
  helperTextColor: '#d1fae5',
  buttonBgColor: '#dc2626',
  buttonFrameBgColor: '#009b3a',
  buttonTextColor: '#ffffff',
  iconBoxBgColor: '#059669',
  iconColor: '#ffffff',
  interactiveAccentColor: '#ff6b00',
};

export const DEFAULT_PORTAL_SETTINGS: PlatformPortalSettings = {
  visibility: {
    announcementBar: true,
    mainHeader: true,
    heroSection: true,
    heroMetrics: false,
    masterTemplateShowcase: false,
    catalogSection: true,
    donationsSection: true,
    searchFilter: true,
    cityFilter: true,
    pillarsSection: true,
    footerSection: true,
  },
  texts: {
    announcementBadge: 'SaaS Multi-Tenant',
    announcementText: 'المنصة السحابية الموحدة لإدارة الجمعيات بنظام استقلال البيانات التام والصلاحيات المتعددة',
    headerBrandName: 'SYOMAX منصة العمل الجمعوي',
    headerBrandTagline: 'منظومة رقمية شاملة لإدارة وتطوير العمل الجمعوي',
    createAssociationButtonText: 'إنشاء منصة احترافية للجمعية',
    heroBadge: 'نظام مستقل لكل جمعية • Multi-Tenant & Multi-User Architecture',
    heroTitleLine1: 'أنشئ منصة رقمية متكاملة لجمعيتك',
    heroTitleHighlight: 'خلال دقيقة واحدة فقط',
    heroDescription: 'المنصة تتيح لأي جمعية الحصول فوراً على نسخة إلكترونية مستقلة بالكامل مبنية على هيكل وتصميم قالب «جمعية النور للتنمية والتضامن»، مع لوحة تحكم إدارية خاصة، إدارة مالية شفافة، بطاقات منخرطين، وعزل تام لقواعد البيانات.',
    heroCtaButtonText: 'إنشاء منصة احترافية للجمعية الآن',
    heroPreviewTemplateButtonText: 'معاينة القالب النموذجي (جمعية النور)',
    masterTemplateBadge: 'القالب الأساسي المعتمد (Master Template)',
    masterTemplateDescription: 'هذا هو النموذج والتصميم الذي يُستنسخ منه هيكل كل جمعية جديدة تسجل في المنصة. يحتوي على أقسام الأنشطة الميدانية، الدفتر المالي للشفافية، بطاقات الانخراط برمز QR، وحملات التبرع.',
    masterTemplateButtonText: 'معاينة وتصفح القالب الأساسي',
    catalogBadge: 'القالب الأساسي المعتمد • Master Template',
    catalogTitle: 'النموذج المعتمد بالواجهة العامة للمنصة',
    catalogDescription: 'تُعرض حصريًا «جمعية النور للتنمية والتضامن» كقالب أساسي معتمد، بينما تبقى منصات الجمعيات المنشأة من طرف المستخدمين خاصة ومستقلة وتُدار حصريًا عبر الإدارة العامة (Super Admin).',
    donationsSectionTitle: 'تبرع وشارك في مشاريع التنمية',
    donationsSectionDesc: 'ساهم وشارك في الخير. تبرع وساهم في دعم مشاريع الجمعيات ومبادراتها الخيرية والتنموية، وكن جزءًا من صناعة أثر إيجابي في المجتمع.',
    donationsSectionCoverImage: DEFAULT_DONATIONS_COVER_IMAGE,
    donationsSectionCoverOverlayOpacity: DEFAULT_DONATIONS_COVER_OPACITY,
    searchPlaceholder: 'ابحث عن جمعية بالاسم أو المدينة...',
    pillarsTitle: 'ماذا تحصل كل جمعية عند إنشائها؟',
    pillarsSubtitle: 'كل جمعية تنضم للمنصة تحصل تلقائياً على نسخة مستقلة كاملة من كافة وظائف قالب جمعية النور',
    pillar1Title: 'إدارة مالية شفافة بالكامل',
    pillar1Desc: 'لوحة تحكم للمصاريف والمداخيل، إيصالات الدفع، إثباتات الفواتير، ومتابعة الرصيد المالي المباشر مع عزل تام عن سائر الجمعيات.',
    pillar2Title: 'إدارة المنخرطين والاشتراكات',
    pillar2Desc: 'إدارة وتتبع المنخرطين واشتراكاتهم، مع إمكانية تسجيل المنخرطين عن بُعد',
    pillar3Title: 'أدمن من الدرجة الثانية بصلاحيات محدودة',
    pillar3Desc: 'يمكن للأدمن الرئيسي تعيين موظفين أو مساعدين ومنحهم صلاحيات محددة للقيام بمهام وأعمال معينة داخل الجمعية',
    pillar4Title: 'إنشاء حملات التبرع',
    pillar4Desc: 'إمكانية إنشاء وإدارة حملات التبرع لتمويل المشاريع الخيرية وجمع المساهمات الداعمة بكل سهولة وشفافية من خلال لوحة التحكم الخاصة بكل جمعية.',
    pillar5Title: 'عرض جميع الأعمال والأنشطة',
    pillar5Desc: 'قسم مخصص لعرض وتوثيق كافة الأعمال والأنشطة الخيرية والتنموية بالصور والتفاصيل أمام الزوار والمنخرطين بطريقة منظمة واحترافية.',
    pillar6Title: 'إستفادة من تبرعات مالية',
    pillar6Desc: 'استفد من تبرعات مالية ومساهمات المنخرطين الجدد والمحسنين، واستقطب دعم القطاع الخاص والجالية المقيمة بالخارج، لبناء شراكات وتمويل مشاريعك الخيرية والتنموية وتحقيق أثر أكبر في المجتمع.',
    pillar7Title: 'توليد بطاقة انخراط إلكترونية لكل منخرط',
    pillar7Desc: 'إصدار بطاقة انخراط إلكترونية رسمية ومُخصّصة لكل منخرط تتضمن بيانات العضوية ورقم الانخراط، جاهزة للعرض والتحميل والطباعة فوراً.',
    pillar8Title: 'إنشاء قرارات التصويت عن بعد',
    pillar8Desc: 'إنشاء وإدارة قرارات ومشاريع التصويت الإلكتروني للمنخرطين عن بُعد بكل شفافية، مع تتبع نتائج التصويت ونسب الموافقة بشكل فوري ومنظم.',
    footerBrandName: 'SYOMAX منصة العمل الجمعوي - Smart Multi-Association Platform',
    footerCopyrightText: 'جميع الحقوق محفوظة © • القالب المعتمد: جمعية النور للتنمية والتضامن',
  },
  watchVideosColors: { ...DEFAULT_WATCH_VIDEOS_COLORS },
  lastUpdated: '1970-01-01T00:00:00.000Z',
  updatedBy: 'Super Admin',
};

const DB_DIR = path.resolve(process.cwd(), 'data');
const DB_FILENAME = 'portal_settings_database.json';
const DB_FILE = path.join(DB_DIR, DB_FILENAME);

// In-memory cache
let inMemoryPortalSettings: PlatformPortalSettings | null = null;

function parsePortalSettingsObject(parsed: any, currentPlatformName: string): PlatformPortalSettings {
  const loadedTexts = {
    ...DEFAULT_PORTAL_SETTINGS.texts,
    ...(parsed.texts || {}),
  };
  if (currentPlatformName && !parsed.texts?.headerBrandName) {
    loadedTexts.headerBrandName = currentPlatformName;
  }
  if (loadedTexts.headerBrandName) {
    loadedTexts.headerBrandName = loadedTexts.headerBrandName
      .replace(/منظومة الجنى الرقمية للعمل الجمعوي/g, 'SYOMAX منصة العمل الجمعوي')
      .replace(/\byoux\b/gi, 'SYOMAX')
      .replace(/\bsyoumax\b/gi, 'SYOMAX')
      .replace(/\bAljana\b/gi, 'SYOMAX');
  }
  if (loadedTexts.footerBrandName) {
    loadedTexts.footerBrandName = loadedTexts.footerBrandName
      .replace(/منظومة الجنى الرقمية للعمل الجمعوي/g, 'SYOMAX منصة العمل الجمعوي')
      .replace(/\byoux\b/gi, 'SYOMAX')
      .replace(/\bsyoumax\b/gi, 'SYOMAX')
      .replace(/\bAljana\b/gi, 'SYOMAX');
  }
  if (typeof loadedTexts.pillar2Title === 'string' && loadedTexts.pillar2Title.trim() === 'سجلات الأعضاء والاشتراكات') {
    loadedTexts.pillar2Title = DEFAULT_PORTAL_SETTINGS.texts.pillar2Title;
  }
  if (typeof loadedTexts.pillar2Desc === 'string' && loadedTexts.pillar2Desc.trim() === 'استمارة تسجيل قابلة للتخصيص') {
    loadedTexts.pillar2Desc = DEFAULT_PORTAL_SETTINGS.texts.pillar2Desc;
  }
  if (typeof loadedTexts.pillar3Title === 'string' && loadedTexts.pillar3Title.trim() === 'أدمن بدرجات وصلاحيات دقيقة') {
    loadedTexts.pillar3Title = DEFAULT_PORTAL_SETTINGS.texts.pillar3Title;
  }
  if (
    typeof loadedTexts.pillar3Desc === 'string' &&
    (loadedTexts.pillar3Desc.trim() === 'صاحب الجمعية يمتلك الصلاحية الكاملة' ||
      loadedTexts.pillar3Desc.trim() ===
        'يمكن للأدمن الرئيسي تعيين موظفين أو مساعدين ومنحهم صلاحيات محدودة للقيام بمهام وأعمال معينة داخل الجمعية')
  ) {
    loadedTexts.pillar3Desc = DEFAULT_PORTAL_SETTINGS.texts.pillar3Desc;
  }

  const rawWatchColors = {
    ...DEFAULT_WATCH_VIDEOS_COLORS,
    ...(parsed.watchVideosColors || {}),
  };
  if (!rawWatchColors.buttonBgColor || rawWatchColors.buttonBgColor.toLowerCase() === '#ff6b00') {
    rawWatchColors.buttonBgColor = '#dc2626';
  }
  if (!rawWatchColors.buttonTextColor) {
    rawWatchColors.buttonTextColor = '#ffffff';
  }

  return {
    visibility: {
      ...DEFAULT_PORTAL_SETTINGS.visibility,
      ...(parsed.visibility || {}),
    },
    texts: loadedTexts,
    theme: parsed.theme || DEFAULT_PORTAL_SETTINGS.theme,
    watchVideosColors: rawWatchColors,
    logoUrl: parsed.logoUrl || parsed.texts?.platformLogoUrl || '',
    lastUpdated: parsed.lastUpdated || '1970-01-01T00:00:00.000Z',
    updatedBy: parsed.updatedBy || 'Super Admin',
  };
}

export function loadPortalSettingsDatabase(forceFresh = false): PlatformPortalSettings {
  if (!forceFresh && inMemoryPortalSettings) {
    return inMemoryPortalSettings;
  }

  try {
    if (!fs.existsSync(DB_DIR)) {
      fs.mkdirSync(DB_DIR, { recursive: true });
    }

    // Check platform identity name if available
    let currentPlatformName = '';
    try {
      const identityFile = path.join(DB_DIR, 'platform_identity_database.json');
      if (fs.existsSync(identityFile)) {
        const idData = JSON.parse(fs.readFileSync(identityFile, 'utf-8'));
        if (idData && idData.platformName) {
          currentPlatformName = idData.platformName.trim();
        }
      }
    } catch {}

    const candidates = readAllVaultFileCandidates(DB_FILENAME);
    let bestSettings: PlatformPortalSettings | null = null;
    let bestTs = -1;
    let bestSource: 'primary' | 'mirror' | null = null;

    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c.content);
        if (!parsed || typeof parsed !== 'object') continue;
        const normalized = parsePortalSettingsObject(parsed, currentPlatformName);
        const ts = Date.parse(normalized.lastUpdated || '1970-01-01T00:00:00.000Z');
        const effectiveTs = Number.isFinite(ts) ? ts : 0;
        if (effectiveTs > bestTs) {
          bestTs = effectiveTs;
          bestSettings = normalized;
          bestSource = c.source;
        }
      } catch {
        // Ignore malformed candidate
      }
    }

    if (bestSettings) {
      inMemoryPortalSettings = bestSettings;
      if (bestSource === 'mirror') {
        savePortalSettingsDatabase(bestSettings);
      }
      return inMemoryPortalSettings;
    }
  } catch (err) {
    console.error('[PortalSettingsDB] Error loading database:', err);
  }

  inMemoryPortalSettings = {
    ...DEFAULT_PORTAL_SETTINGS,
    logoUrl: '/syomax-logo.jpg',
    texts: {
      ...DEFAULT_PORTAL_SETTINGS.texts,
      platformLogoUrl: '/syomax-logo.jpg',
      donationsSectionCoverImage: DEFAULT_DONATIONS_COVER_IMAGE,
    },
    lastUpdated: '1970-01-01T00:00:00.000Z',
  };
  savePortalSettingsDatabase(inMemoryPortalSettings);
  return inMemoryPortalSettings;
}

export function savePortalSettingsDatabase(settings: PlatformPortalSettings): void {
  try {
    if (!fs.existsSync(DB_DIR)) {
      fs.mkdirSync(DB_DIR, { recursive: true });
    }
    const sanitized = writeJsonFileAtomicSync(DB_FILE, settings, 'portal_cover');
    inMemoryPortalSettings = sanitized;
    writeVaultFileWithPersistentMirror(DB_FILENAME, JSON.stringify(sanitized, null, 2));
  } catch (err) {
    console.error('[PortalSettingsDB] Error saving to disk:', err);
    throw new Error('تعذر حفظ بيانات إعدادات واجهة المنصة على القرص الدائم');
  }
}

function readBody(req: IncomingMessage): Promise<any> {
  return readLargeJsonBody(req, 100 * 1024 * 1024);
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, stripSecretsDeep(data));
}

// Helper to save base64 image data URL to disk AND Cloud Firestore permanently (with strict magic-byte validation)
async function saveBase64Image(
  dataUrl: string,
  prefix: string,
  imagesDir: string,
  category = 'logos',
  uploadedBy = 'Super Admin',
  uploadedByUid = 'super_admin'
): Promise<string> {
  if (!dataUrl || !dataUrl.startsWith('data:')) return dataUrl;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
  if (!match) {
    throw new Error('صيغة البيانات Base64 للصورة غير صالحة.');
  }
  const mimeType = match[1].toLowerCase().split(';')[0].trim();
  const base64Data = match[2];
  const buffer = Buffer.from(base64Data, 'base64');
  const check = validateSafeUploadedBuffer(buffer, mimeType, '', { allowVideo: false });
  if (!check.ok || check.kind !== 'image') {
    throw new Error(check.ok ? 'يُسمح فقط برفع صور آمنة (JPG, PNG, WEBP, GIF).' : check.error);
  }

  const ext = check.ext || '.jpg';
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'portal-img';
  const filename = `${safePrefix}-${hash}${ext}`;
  const diskPath = path.join(imagesDir, filename);

  if (!fs.existsSync(diskPath)) {
    const tmpPath = `${diskPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, diskPath);
  }

  for (const mirrorBase of getPersistentMirrorDirs()) {
    try {
      const mirrorImagesDir = path.join(mirrorBase, 'images');
      if (!fs.existsSync(mirrorImagesDir)) {
        fs.mkdirSync(mirrorImagesDir, { recursive: true, mode: 0o700 });
      }
      const mirrorPath = path.join(mirrorImagesDir, filename);
      if (!fs.existsSync(mirrorPath)) {
        const tmpMirror = `${mirrorPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpMirror, buffer);
        fs.renameSync(tmpMirror, mirrorPath);
      }
    } catch {
      // Non-fatal
    }
  }

  const imageUrl = `/api/images/${filename}`;
  await persistFileToCloudFirestore(buffer, {
    filename,
    originalName: filename,
    mimeType: check.mime,
    size: buffer.length,
    url: imageUrl,
    tenantId: 'portal',
    category,
    uploadedBy,
    uploadedByUid,
  });

  return imageUrl;
}

let lastPortalCloudReconcileAt = 0;
const PORTAL_CLOUD_RECONCILE_TTL_MS = 5 * 60_000;

async function reconcilePortalSettingsWithCloud(
  localSettings: PlatformPortalSettings
): Promise<PlatformPortalSettings> {
  const isColdLocal = localSettings.lastUpdated === '1970-01-01T00:00:00.000Z';
  if (isFirestoreReadQuotaCoolingDown()) {
    return localSettings;
  }
  if (hasPendingCloudSyncForDoc('portal_settings', 'main') && !isColdLocal) {
    return localSettings;
  }
  const now = Date.now();
  if (!isColdLocal && now - lastPortalCloudReconcileAt < PORTAL_CLOUD_RECONCILE_TTL_MS) {
    return localSettings;
  }

  return singleflight('reconcile:portal_settings', async () => {
    const innerNow = Date.now();
    if (isFirestoreReadQuotaCoolingDown()) {
      return inMemoryPortalSettings || localSettings;
    }
    if (!isColdLocal && innerNow - lastPortalCloudReconcileAt < PORTAL_CLOUD_RECONCILE_TTL_MS) {
      return inMemoryPortalSettings || localSettings;
    }
    lastPortalCloudReconcileAt = innerNow;

    try {
      const cloudDoc = await getDocFromFirebaseServer<any>('portal_settings', 'main');
    if (cloudDoc && typeof cloudDoc === 'object') {
      const cloudTs = Math.max(
        Date.parse(String(cloudDoc.lastUpdated || '')) || 0,
        Date.parse(String(cloudDoc._updatedAt || '')) || 0,
        Date.parse(String(cloudDoc.updatedAt || '')) || 0
      );
      const localTs = isColdLocal ? 0 : Date.parse(String(localSettings.lastUpdated || '')) || 0;

      if (isColdLocal || cloudTs > localTs) {
        const resolvedLogo =
          cloudDoc.logoUrl !== undefined
            ? String(cloudDoc.logoUrl)
            : cloudDoc.texts?.platformLogoUrl !== undefined
            ? String(cloudDoc.texts.platformLogoUrl)
            : localSettings.logoUrl || '';

        const merged: PlatformPortalSettings = {
          visibility: {
            ...localSettings.visibility,
            ...(cloudDoc.visibility || {}),
          },
          texts: {
            ...localSettings.texts,
            ...(cloudDoc.texts || {}),
            platformLogoUrl: resolvedLogo,
          },
          theme: {
            ...(localSettings.theme || {}),
            ...(cloudDoc.theme || {}),
          },
          watchVideosColors: {
            ...DEFAULT_WATCH_VIDEOS_COLORS,
            ...(localSettings.watchVideosColors || {}),
            ...(cloudDoc.watchVideosColors || {}),
          },
          logoUrl: resolvedLogo,
          lastUpdated: cloudDoc.lastUpdated || cloudDoc._updatedAt || new Date().toISOString(),
          updatedBy: cloudDoc.updatedBy || localSettings.updatedBy || 'Super Admin',
        };
        savePortalSettingsDatabase(merged);
        return merged;
      }
    }
    } catch (err) {
      console.warn('[PortalSettingsDB] Cloud reconcile notice:', err);
    }
    return inMemoryPortalSettings || localSettings;
  });
}

export async function handlePortalSettingsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/portal-settings')) {
    return false;
  }

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  const currentSettings = loadPortalSettingsDatabase(req.method !== 'GET');

  // 1. GET /api/portal-settings - retrieve current settings (Public, pre-serialized + gzipped)
  if (req.method === 'GET') {
    const reconciled = await reconcilePortalSettingsWithCloud(currentSettings);
    const cacheKey = `portal_settings:${reconciled.lastUpdated || '0'}`;
    return sendCachedPublicJson(
      req,
      res,
      cacheKey,
      () =>
        stripSecretsDeep({
          success: true,
          settings: reconciled,
          lastUpdated: reconciled.lastUpdated,
        }),
      30_000
    );
  }

  // 2. POST /api/portal-settings/reset - reset to default configuration (Platform Admin only)
  if (req.method === 'POST' && (url === '/api/portal-settings/reset' || url.startsWith('/api/portal-settings/reset?'))) {
    const caller = requirePlatformAdmin(req, res, 'portal_settings_manage');
    if (!caller) return true;

    try {
      const nowIso = new Date().toISOString();
      const resetSettings: PlatformPortalSettings = {
        visibility: { ...DEFAULT_PORTAL_SETTINGS.visibility },
        texts: {
          ...DEFAULT_PORTAL_SETTINGS.texts,
          platformLogoUrl: '',
        },
        theme: { ...DEFAULT_PORTAL_SETTINGS.theme },
        watchVideosColors: { ...DEFAULT_WATCH_VIDEOS_COLORS },
        logoUrl: '',
        lastUpdated: nowIso,
        updatedBy: caller.displayName || 'Super Admin (Reset to Defaults)',
      };

      savePortalSettingsDatabase(resetSettings);
      lastPortalCloudReconcileAt = Date.now();
      await saveDocToFirebaseServer('portal_settings', 'main', {
        ...resetSettings,
        _updatedAt: nowIso,
      }).catch(() => {});

      try {
        const {
          loadPlatformIdentityDatabase,
          savePlatformIdentityDatabase,
          syncPlatformIdentityToCloud,
        } = await import('./platformIdentityApiHandler');
        const idDb = loadPlatformIdentityDatabase(true);
        idDb.platformLogo = '';
        idDb.updatedAt = nowIso;
        idDb.updatedBy = caller.displayName || 'Super Admin (Reset to Defaults)';
        savePlatformIdentityDatabase(idDb);
        await syncPlatformIdentityToCloud(idDb);
      } catch {}

      sendJson(
        res,
        200,
        {
          success: true,
          message: 'تمت استعادة الإعدادات الافتراضية لواجهة المنصة العامة بنجاح',
          settings: resetSettings,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[PortalSettingsDB] Error resetting settings:', err);
      sendJson(res, 500, { success: false, error: err.message || 'فشل في استعادة الإعدادات الافتراضية' }, req);
      return true;
    }
  }

  // 3. POST or PUT /api/portal-settings - save custom settings (Platform Admin only)
  if (req.method === 'POST' || req.method === 'PUT') {
    const caller = requirePlatformAdmin(req, res, 'portal_settings_manage');
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const incoming = body.settings || body;

      if (!incoming || typeof incoming !== 'object') {
        sendJson(res, 400, { success: false, error: 'بيانات إعدادات واجهة المنصة غير صالحة' }, req);
        return true;
      }

      const incomingWatchColors =
        body.watchVideosColors && typeof body.watchVideosColors === 'object'
          ? body.watchVideosColors
          : incoming.watchVideosColors;

      // Ensure images directory exists
      const imagesDir = path.join(path.resolve(process.cwd(), 'data'), 'images');
      if (!fs.existsSync(imagesDir)) {
        fs.mkdirSync(imagesDir, { recursive: true });
      }

      // Offload all media files (cover image, logo, hero background) to permanent disk + Cloud Firestore storage
      let coverImage = incoming.texts?.donationsSectionCoverImage ?? currentSettings.texts.donationsSectionCoverImage;
      if (typeof coverImage === 'string' && coverImage.startsWith('data:')) {
        try {
          coverImage = await saveBase64Image(
            coverImage,
            'portal-cover',
            imagesDir,
            'covers',
            caller.displayName,
            caller.subjectId
          );
        } catch (imgErr: any) {
          sendJson(res, 400, { success: false, error: imgErr?.message || 'صورة الغلاف غير صالحة.' }, req);
          return true;
        }
      }

      const logoExplicitlyProvided =
        incoming.logoUrl !== undefined || incoming.texts?.platformLogoUrl !== undefined;
      let logoUrl =
        incoming.logoUrl !== undefined
          ? String(incoming.logoUrl || '').trim()
          : incoming.texts?.platformLogoUrl !== undefined
          ? String(incoming.texts.platformLogoUrl || '').trim()
          : currentSettings.logoUrl ?? '';
      if (typeof logoUrl === 'string' && logoUrl.startsWith('data:')) {
        try {
          logoUrl = await saveBase64Image(
            logoUrl,
            'portal-logo',
            imagesDir,
            'logos',
            caller.displayName,
            caller.subjectId
          );
        } catch (imgErr: any) {
          sendJson(res, 400, { success: false, error: imgErr?.message || 'صورة الشعار غير صالحة.' }, req);
          return true;
        }
      }

      let heroBackgroundImage = incoming.texts?.heroBackgroundImage ?? currentSettings.texts?.heroBackgroundImage ?? '';
      if (typeof heroBackgroundImage === 'string' && heroBackgroundImage.startsWith('data:')) {
        try {
          heroBackgroundImage = await saveBase64Image(
            heroBackgroundImage,
            'portal-hero-bg',
            imagesDir,
            'banners',
            caller.displayName,
            caller.subjectId
          );
        } catch (imgErr: any) {
          sendJson(res, 400, { success: false, error: imgErr?.message || 'صورة الخلفية غير صالحة.' }, req);
          return true;
        }
      }

      let watchVideosCoverImage =
        incomingWatchColors?.coverImageUrl !== undefined
          ? incomingWatchColors.coverImageUrl
          : currentSettings.watchVideosColors?.coverImageUrl ??
            DEFAULT_WATCH_VIDEOS_COLORS.coverImageUrl;
      if (typeof watchVideosCoverImage === 'string' && watchVideosCoverImage.startsWith('data:')) {
        try {
          watchVideosCoverImage = await saveBase64Image(
            watchVideosCoverImage,
            'portal-watch-videos-cover',
            imagesDir,
            'covers',
            caller.displayName,
            caller.subjectId
          );
        } catch (imgErr: any) {
          sendJson(res, 400, { success: false, error: imgErr?.message || 'صورة غلاف الفيديو غير صالحة.' }, req);
          return true;
        }
      }

      const incomingBrandName = incoming.texts?.headerBrandName?.trim();
      const resolvedHeaderBrandName = incomingBrandName || currentSettings.texts.headerBrandName;
      const nowIso = new Date().toISOString();

      const updatedSettings: PlatformPortalSettings = {
        visibility: {
          ...currentSettings.visibility,
          ...(incoming.visibility || {}),
        },
        texts: {
          ...currentSettings.texts,
          ...(incoming.texts || {}),
          headerBrandName: resolvedHeaderBrandName,
          donationsSectionCoverImage: coverImage,
          platformLogoUrl: logoUrl,
          heroBackgroundImage: heroBackgroundImage,
        },
        theme: {
          ...(currentSettings.theme || {}),
          ...(incoming.theme || {}),
        },
        watchVideosColors: {
          ...DEFAULT_WATCH_VIDEOS_COLORS,
          ...(currentSettings.watchVideosColors || {}),
          ...(incomingWatchColors || {}),
          coverImageUrl: watchVideosCoverImage,
        },
        logoUrl: logoUrl,
        lastUpdated: nowIso,
        updatedBy: caller.displayName || 'Super Admin',
      };

      savePortalSettingsDatabase(updatedSettings);
      lastPortalCloudReconcileAt = Date.now();
      const verifiedSaved = loadPortalSettingsDatabase(true);

      // Mirror authoritative settings to Cloud Firestore (portal_settings/main)
      const cloudPortalSaved = await saveDocToFirebaseServer('portal_settings', 'main', {
        ...verifiedSaved,
        _updatedAt: verifiedSaved.lastUpdated,
      }).catch(() => false);

      // Also sync brand name & logo (including removal!) to platform identity (disk + Cloud Firestore)
      let cloudIdentitySaved = true;
      try {
        const {
          loadPlatformIdentityDatabase,
          savePlatformIdentityDatabase,
          syncPlatformIdentityToCloud,
        } = await import('./platformIdentityApiHandler');
        const idDb = loadPlatformIdentityDatabase(true);
        let idChanged = false;
        if (incomingBrandName && idDb.platformName !== incomingBrandName) {
          idDb.platformName = incomingBrandName;
          idChanged = true;
        }
        if (logoExplicitlyProvided && idDb.platformLogo !== logoUrl) {
          idDb.platformLogo = logoUrl;
          idChanged = true;
        }
        if (idChanged) {
          idDb.updatedAt = nowIso;
          idDb.updatedBy = caller.displayName || 'Super Admin';
          savePlatformIdentityDatabase(idDb);
          cloudIdentitySaved = await syncPlatformIdentityToCloud(idDb);
        }
      } catch (idSyncErr) {
        console.warn('[PortalSettingsDB] Notice: Could not sync identity database:', idSyncErr);
      }

      const cloudPersisted = Boolean(cloudPortalSaved && cloudIdentitySaved);

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted,
          message: cloudPersisted
            ? 'تم حفظ إعدادات واجهة المنصة العامة بنجاح في قاعدة البيانات السحابية الدائمة'
            : 'تم حفظ إعدادات واجهة المنصة في الخادم الدائم (بانتظار ربط حساب Firebase للمزامنة السحابية)',
          settings: verifiedSaved,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[PortalSettingsDB] Error saving portal settings:', err);
      sendJson(res, 500, { success: false, error: err.message || 'خطأ أثناء حفظ إعدادات واجهة المنصة' }, req);
      return true;
    }
  }

  return false;
}
