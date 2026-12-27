import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { UIElementConfig } from '../types';
import { initialUIElements } from '../initialData';
import {
  DATA_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  hasTenantCloudWriteCapability,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForDoc,
} from './firebaseServerStorage';
import {
  sendSecureJson,
  resolveVerifiedCaller,
  requireTenantAdmin,
  hasTenantSectionPermission,
  stripSecretsDeep,
} from './securityMiddleware';

const uiElementsCloudReconcileCache = new Map<string, number>();
const UI_RECONCILE_TTL_MS = 5 * 60_000;

function getUIElementsFile(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'ui_elements_database.json');
  }
  return path.join(DATA_DIR, `ui_elements_database_${clean}.json`);
}

export function readUIElementsFromDisk(tenantId?: string | null): UIElementConfig[] {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const filePath = getUIElementsFile(cleanTenant);

  if (!fs.existsSync(filePath)) {
    const seeded = initialUIElements
      .filter((el) => el.id !== 'pillars_section' && el.id !== 'gateway_financials')
      .map((el) => {
        if (el.id === 'current_financial_balance' || el.id === 'proof_document_preview') {
          return { ...el, enabled: true, visibleToNonMembers: false };
        }
        return { ...el };
      });
    writeJsonFileAtomicSync(filePath, seeded, 'ui_elements');
    return seeded;
  }

  const parsed = readJsonFileSync<UIElementConfig[]>(filePath, () => []);
  if (Array.isArray(parsed) && parsed.length > 0) {
    const map = new Map<string, UIElementConfig>();
    for (const def of initialUIElements) {
      if (def.id === 'pillars_section' || def.id === 'gateway_financials') continue;
      map.set(def.id, { ...def });
    }
    let didMigrateElement = false;
    for (const item of parsed) {
      if (item && item.id && item.id !== 'pillars_section' && item.id !== 'gateway_financials') {
        const existing = map.get(item.id) || ({} as UIElementConfig);
        const merged = { ...existing, ...item };
        if (merged.id === 'current_financial_balance' || merged.id === 'proof_document_preview') {
          if (merged.enabled !== true || merged.visibleToNonMembers !== false) {
            didMigrateElement = true;
          }
          merged.enabled = true;
          merged.visibleToNonMembers = false;
        }
        if (merged.id === 'gateway_members' && !merged._gatewayMembersDefaultHiddenV2) {
          merged.enabled = false;
          merged._gatewayMembersDefaultHiddenV2 = true;
          didMigrateElement = true;
        }
        if (
          merged.id === 'gateway_ledger' &&
          merged.descriptionAr === 'زر وبطاقة الدخول إلى سجل الشفافية المباشر الموثق بالفواتير والوصولات'
        ) {
          merged.descriptionAr = 'سجل الشفافية والحكامة المالية — تعرف على المداخيل والمصاريف';
          didMigrateElement = true;
        }
        map.set(item.id, merged);
      }
    }
    const result = Array.from(map.values()).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (didMigrateElement) {
      writeJsonFileAtomicSync(filePath, result, 'ui_elements');
    }
    return result;
  }

  return initialUIElements
    .filter((el) => el.id !== 'pillars_section' && el.id !== 'gateway_financials')
    .map((el) =>
      el.id === 'current_financial_balance' || el.id === 'proof_document_preview'
        ? { ...el, enabled: true, visibleToNonMembers: false }
        : { ...el }
    );
}

export function writeUIElementsToDisk(
  elements: UIElementConfig[],
  tenantId?: string | null,
  syncFirestore = true
): void {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const filePath = getUIElementsFile(cleanTenant);
  const cleaned = (Array.isArray(elements) ? elements : [])
    .filter((el) => el && el.id !== 'pillars_section' && el.id !== 'gateway_financials')
    .map((el) => {
      if (el.id === 'current_financial_balance' || el.id === 'proof_document_preview') {
        return { ...el, enabled: true, visibleToNonMembers: false };
      }
      if (el.id === 'gateway_members' && !el._gatewayMembersDefaultHiddenV2) {
        return { ...el, _gatewayMembersDefaultHiddenV2: true };
      }
      return el;
    });
  writeJsonFileAtomicSync(filePath, cleaned, 'ui_elements');
  uiElementsCloudReconcileCache.set(`ui_${cleanTenant}`, Date.now());

  if (syncFirestore) {
    const nowIso = new Date().toISOString();
    saveDocToFirebaseServer('ui_elements', cleanTenant, {
      tenantId: cleanTenant,
      elements: cleaned,
      updatedAt: nowIso,
      _updatedAt: nowIso,
    }).catch(() => {});
  }
}

async function persistUIElementsAndCloud(
  elements: UIElementConfig[],
  tenantId?: string | null
): Promise<boolean> {
  const cleanTenant = normalizeTenantId(tenantId);
  writeUIElementsToDisk(elements, cleanTenant, false);
  const nowIso = new Date().toISOString();
  const cleaned = readUIElementsFromDisk(cleanTenant);
  const savedOk = await saveDocToFirebaseServer('ui_elements', cleanTenant, {
    tenantId: cleanTenant,
    elements: cleaned,
    updatedAt: nowIso,
    _updatedAt: nowIso,
  }).catch(() => false);
  if (!savedOk && hasTenantCloudWriteCapability(cleanTenant)) {
    const err: any = new Error('تعذر حفظ إعدادات عناصر الواجهة في قاعدة البيانات السحابية (Firebase Firestore).');
    err.statusCode = 502;
    throw err;
  }
  return savedOk;
}

async function reconcileUIElementsFromCloudFirestore(
  tenantId: string,
  force = false
): Promise<UIElementConfig[]> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localElements = readUIElementsFromDisk(cleanTenant);
  if (isFirestoreReadQuotaCoolingDown() || hasPendingCloudSyncForDoc('ui_elements', cleanTenant)) {
    return localElements;
  }
  const cacheKey = `ui_${cleanTenant}`;
  const lastCheck = uiElementsCloudReconcileCache.get(cacheKey) || 0;
  if (!force && Date.now() - lastCheck < UI_RECONCILE_TTL_MS) {
    return localElements;
  }
  uiElementsCloudReconcileCache.set(cacheKey, Date.now());

  try {
    const cloudDoc = await getDocFromFirebaseServer<any>('ui_elements', cleanTenant);
    if (cloudDoc && Array.isArray(cloudDoc.elements) && cloudDoc.elements.length > 0) {
      const cloudTs = new Date(cloudDoc._updatedAt || cloudDoc.updatedAt || 0).getTime();
      let maxLocalTs = 0;
      for (const el of localElements) {
        const ts = new Date((el as any).updatedAt || 0).getTime();
        if (ts > maxLocalTs) maxLocalTs = ts;
      }
      if (cloudTs > maxLocalTs) {
        writeUIElementsToDisk(cloudDoc.elements, cleanTenant, false);
        return readUIElementsFromDisk(cleanTenant);
      }
    }
  } catch {}
  return localElements;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, stripSecretsDeep(data));
  return true;
}

function authorizeUiMutation(
  req: IncomingMessage,
  res: ServerResponse,
  targetTenant: string,
  action: 'canEdit' | 'canDelete'
): boolean {
  const caller = requireTenantAdmin(req, res, targetTenant, {
    allowPlatformSubAdminPermission: 'content_manage',
  });
  if (!caller) return false;

  if (caller.role === 'sub_admin') {
    const allowed = hasTenantSectionPermission(caller, 'uiElements', action);
    if (!allowed) {
      sendJson(
        res,
        403,
        {
          success: false,
          error: 'ممنوع: لا تملك صلاحية تعديل عناصر الواجهة أو إعدادات الظهور.',
          statusCode: 403,
        },
        req
      );
      return false;
    }
  }
  return true;
}

export async function handleUIElementsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = (req.url || '').split('?')[0];

  if (!url.startsWith('/api/ui-elements')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    return sendJson(res, 204, {}, req);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  } catch {
    parsedUrl = new URL('http://localhost' + (req.url || ''));
  }

  const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const queryTenant = parsedUrl.searchParams.get('tenantId')?.trim();
  const tenantId = normalizeTenantId(headerTenant || queryTenant);
  const method = req.method?.toUpperCase();

  try {
    const forceCloud = parsedUrl.searchParams.get('force') === 'true';

    if (url.startsWith('/api/ui-elements')) {
      // 1. GET /api/ui-elements (Public UI layout)
      if (method === 'GET' && (url === '/api/ui-elements' || url === '/api/ui-elements/')) {
        const elements = await reconcileUIElementsFromCloudFirestore(tenantId, forceCloud);
        return sendJson(
          res,
          200,
          {
            success: true,
            tenantId,
            elements,
            updatedAt: new Date().toISOString(),
          },
          req
        );
      }

      // 2. POST /api/ui-elements/reset
      if (method === 'POST' && url === '/api/ui-elements/reset') {
        if (!resolveVerifiedCaller(req)) {
          return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
        }
        const body = await readLargeJsonBody(req).catch(() => ({}));
        const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
        if (!authorizeUiMutation(req, res, targetTenant, 'canEdit')) return true;

        const defaults = initialUIElements.map((el) => ({
          ...el,
          updatedAt: new Date().toISOString(),
        }));
        await persistUIElementsAndCloud(defaults, targetTenant);
        return sendJson(
          res,
          200,
          {
            success: true,
            tenantId: targetTenant,
            elements: defaults,
            message: 'تمت استعادة الإعدادات الافتراضية لعناصر الواجهة.',
          },
          req
        );
      }

      // 3. PATCH/POST /api/ui-elements/:id/toggle
      const toggleMatch = url.match(/^\/api\/ui-elements\/([^/]+)\/toggle$/);
      if (toggleMatch && (method === 'PATCH' || method === 'POST' || method === 'PUT')) {
        if (!resolveVerifiedCaller(req)) {
          return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
        }
        const elementId = decodeURIComponent(toggleMatch[1]).trim();
        const body = await readLargeJsonBody(req).catch(() => ({}));
        const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
        if (!authorizeUiMutation(req, res, targetTenant, 'canEdit')) return true;

        const current = await reconcileUIElementsFromCloudFirestore(targetTenant, false);
        const idx = current.findIndex((e) => e.id === elementId);
        if (idx === -1) {
          return sendJson(res, 404, { success: false, error: 'العنصر غير موجود.' }, req);
        }
        const nextEnabled = typeof body?.enabled === 'boolean' ? body.enabled : !current[idx].enabled;
        current[idx] = {
          ...current[idx],
          enabled: nextEnabled,
          updatedAt: new Date().toISOString(),
        };
        await persistUIElementsAndCloud(current, targetTenant);
        return sendJson(
          res,
          200,
          {
            success: true,
            tenantId: targetTenant,
            element: current[idx],
            elements: current,
            message: 'تم تحديث حالة تفعيل العنصر وحفظها في قاعدة البيانات.',
          },
          req
        );
      }

      // 4. PUT / PATCH / DELETE /api/ui-elements/:id
      const idMatch = url.match(/^\/api\/ui-elements\/([^/]+)$/);
      if (idMatch && idMatch[1] !== 'reset') {
        const elementId = decodeURIComponent(idMatch[1]).trim();

        if (method === 'DELETE') {
          if (!authorizeUiMutation(req, res, tenantId, 'canDelete')) return true;
          const current = await reconcileUIElementsFromCloudFirestore(tenantId, false);
          const updatedList = current.filter((e) => e.id !== elementId);
          await persistUIElementsAndCloud(updatedList, tenantId);
          return sendJson(
            res,
            200,
            {
              success: true,
              tenantId,
              elements: updatedList,
              message: 'تم حذف العنصر وحفظ التعديلات في قاعدة البيانات.',
            },
            req
          );
        }

        if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
          if (!resolveVerifiedCaller(req)) {
            return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
          }
          const body = await readLargeJsonBody(req).catch(() => ({}));
          const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
          if (!authorizeUiMutation(req, res, targetTenant, 'canEdit')) return true;

          const incoming = body?.element || body || {};
          const current = await reconcileUIElementsFromCloudFirestore(targetTenant, false);
          const idx = current.findIndex((e) => e.id === elementId);
          let updatedElement: UIElementConfig;
          if (idx >= 0) {
            updatedElement = {
              ...current[idx],
              ...incoming,
              id: elementId,
              updatedAt: new Date().toISOString(),
            };
            current[idx] = updatedElement;
          } else {
            updatedElement = {
              ...incoming,
              id: elementId,
              order: incoming.order ?? current.length + 1,
              updatedAt: new Date().toISOString(),
            } as UIElementConfig;
            current.push(updatedElement);
          }
          await persistUIElementsAndCloud(current, targetTenant);
          return sendJson(
            res,
            200,
            {
              success: true,
              tenantId: targetTenant,
              element: updatedElement,
              elements: current,
              message: 'تم تحديث العنصر وحفظه في قاعدة البيانات.',
            },
            req
          );
        }
      }

      // 6. POST or PUT /api/ui-elements (bulk save or single element creation)
      if ((method === 'POST' || method === 'PUT') && (url === '/api/ui-elements' || url === '/api/ui-elements/')) {
        if (!resolveVerifiedCaller(req)) {
          return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
        }
        const body = await readLargeJsonBody(req);
        const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
        if (!authorizeUiMutation(req, res, targetTenant, 'canEdit')) return true;

        const current = await reconcileUIElementsFromCloudFirestore(targetTenant, false);

        if (Array.isArray(body?.elements)) {
          const map = new Map<string, UIElementConfig>();
          for (const el of current) {
            map.set(el.id, { ...el });
          }
          for (const incoming of body.elements) {
            if (incoming && incoming.id) {
              const existing = map.get(incoming.id) || ({} as UIElementConfig);
              map.set(incoming.id, {
                ...existing,
                ...incoming,
                updatedAt: new Date().toISOString(),
              });
            }
          }
          const updatedList = Array.from(map.values()).sort((a, b) => (a.order || 0) - (b.order || 0));
          await persistUIElementsAndCloud(updatedList, targetTenant);
          return sendJson(
            res,
            200,
            {
              success: true,
              tenantId: targetTenant,
              elements: updatedList,
              message: 'تم حفظ إعدادات عناصر الواجهة بشكل دائم في قاعدة البيانات.',
            },
            req
          );
        }

        const singleEl = body?.element || (body?.id || body?.label ? body : null);
        if (singleEl) {
          const elId = singleEl.id || `custom-el-${Date.now()}`;
          const idx = current.findIndex((e) => e.id === elId);
          let savedEl: UIElementConfig;
          if (idx >= 0) {
            savedEl = {
              ...current[idx],
              ...singleEl,
              id: elId,
              updatedAt: new Date().toISOString(),
            };
            current[idx] = savedEl;
          } else {
            savedEl = {
              id: elId,
              key: singleEl.key || elId,
              label: singleEl.label || 'عنصر جديد',
              category: singleEl.category || 'button',
              location: singleEl.location || 'home_hero_actions',
              enabled: singleEl.enabled ?? true,
              visibleToNonMembers: singleEl.visibleToNonMembers ?? true,
              order: singleEl.order ?? current.length + 1,
              isCustom: singleEl.isCustom ?? true,
              ...singleEl,
              updatedAt: new Date().toISOString(),
            };
            current.push(savedEl);
          }
          await persistUIElementsAndCloud(current, targetTenant);
          return sendJson(
            res,
            200,
            {
              success: true,
              tenantId: targetTenant,
              element: savedEl,
              elements: current,
              message: 'تم حفظ العنصر في قاعدة البيانات.',
            },
            req
          );
        }

        return sendJson(res, 400, { success: false, error: 'بيانات عناصر الواجهة غير صالحة.' }, req);
      }
    }

    return sendJson(res, 404, { success: false, error: 'Endpoint not found' }, req);
  } catch (err: any) {
    console.error('[uiElementsApiHandler] Error:', err);
    const status = Number(err?.statusCode) === 502 ? 502 : 500;
    return sendJson(
      res,
      status,
      {
        success: false,
        cloudPersisted: false,
        error: err?.message || 'حدث خطأ في خادم إعدادات عناصر الواجهة.',
      },
      req
    );
  }
}
