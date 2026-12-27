import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import { loadServerEnvOnce } from './persistentSecretsVault';
import {
  hydrateAssistantApiKeyFromCloudVaultIfMissing,
  hydrateAssistantApiKeyIntoEnv,
} from './assistantSecretsVault';
import { checkAdminPermission } from '../security';
import type { CurrentAdminSession, AdminSectionKey } from '../types';

loadServerEnvOnce();
hydrateAssistantApiKeyIntoEnv();
void hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => {});
import {
  getActiveFirebaseAuthContext,
  getFirestoreQuotaDiagnostics,
  runWithFirebaseAuthContext,
} from './firebaseServerStorage';
import { handleVideoApi } from './videoApiHandler';
import { handleActivitiesApi } from './activitiesApiHandler';
import { handleSubAdminsApi, loadSubAdminsDatabase } from './subAdminsApiHandler';
import { handlePollsApi } from './pollsApiHandler';
import { handleSettingsApi } from './settingsApiHandler';
import { handleCampaignsApi } from './campaignsApiHandler';
import { handleAdCampaignsApi } from './adCampaignsApiHandler';
import { handleGeoApi } from './geoApiHandler';
import { handleCurrencyApi } from './currencyApiHandler';
import { handleTenantsApi } from './tenantsApiHandler';
import { handlePortalSettingsApi } from './portalSettingsApiHandler';
import {
  handlePlatformIdentityApi,
  hydrateMasterCredentialsFromCloudIfMissing,
} from './platformIdentityApiHandler';
import { handlePlatformSubAdminsApi } from './platformSubAdminsApiHandler';
import { handleUIElementsApi } from './uiElementsApiHandler';
import { handleCardSettingsApi } from './cardSettingsApiHandler';
import {
  handleTenantRecordsApi,
  reconcileTenantRecordsFromCloudFirestore,
  writeTenantRecordsToDiskAndCloud,
  writeSingleOperationToDiskAndCloud,
} from './tenantRecordsApiHandler';
import { handleTutorialsApi } from './tutorialsApiHandler';
import { handleImageApi } from './imageApiHandler';
import { handleAssociationSectionsApi } from './associationSectionsApiHandler';
import { handlePlatformPaymentsApi } from './platformPaymentsApiHandler';
import { handlePlatformSupportApi } from './platformSupportApiHandler';
import { handleSetupServiceApi } from './setupServiceApiHandler';
import {
  handlePayPalApi,
  hydratePayPalSecretsFromCloudVaultIfMissing,
  readPayPalConfig,
} from './paypalApiHandler';

readPayPalConfig();
void hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => {});
void hydrateMasterCredentialsFromCloudIfMissing().catch(() => {});
import { handleDomainsApi } from './domainsApiHandler';
import { handleAdPromotionApi } from './adPromotionApiHandler';
import { handleAssistantApi } from './assistantApiHandler';
import { handleTranslateApi } from './translateApiHandler';
import { applySeoRobotsHeader, handleSeoEndpoints, injectSeoIntoHtml } from './seoHandler';
import {
  getStorageSystemMetrics,
  normalizeTenantId,
  offloadEmbeddedMediaDeep,
  readLargeJsonBody,
  sendNoCacheJson,
} from './storageEngine';
import {
  withTenantWriteLock,
  getIdempotentOperation,
  recordIdempotentOperation,
  bumpTenantProjectionVersion,
} from './concurrencyEngine';
import {
  applyCorsAndSecurityHeaders,
  enforceRateLimit,
  hasTenantSectionPermission,
  requirePlatformAdmin,
  requireTenantAdmin,
  resolveVerifiedCaller,
} from './securityMiddleware';

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendNoCacheJson(res, statusCode, data, req);
}

/**
 * Vite Middleware Plugin providing Backend API Endpoints & RBAC Security Enforcement
 */
export function associationApiPlugin(): Plugin {
  const apiMiddleware = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url || '';

    if (!url.startsWith('/api/')) {
      applyCorsAndSecurityHeaders(req, res, { isApi: false });
      applySeoRobotsHeader(req, res);
      if (handleSeoEndpoints(req, res)) {
        return;
      }
      return next();
    }

    const isBinaryAsset = url.startsWith('/api/images/') || url.startsWith('/api/videos/stream/');
    applyCorsAndSecurityHeaders(req, res, { isApi: true, isBinaryAsset });
    applySeoRobotsHeader(req, res);

    const rawFirebaseIdToken =
      typeof req.headers['x-firebase-id-token'] === 'string'
        ? req.headers['x-firebase-id-token']
        : undefined;

    await runWithFirebaseAuthContext(rawFirebaseIdToken, async () => {
    try {
      // Handle CORS Preflight
      if (req.method === 'OPTIONS') {
        sendJson(res, 200, { ok: true }, req);
        return;
      }

      // Self-heal secrets from Super-Admin-only Encrypted Cloud Vault on first verified Super Admin request after redeploy
      const fbCtx = getActiveFirebaseAuthContext();
      if (fbCtx.verified && fbCtx.emailVerified && fbCtx.verifiedAdminRole === 'master_super_admin') {
        const g = globalThis as Record<PropertyKey, any>;
        const lastCloudHydrateMs = Number(g.__syomaxCloudSecretsHydrateAttemptMs || 0);
        if (Date.now() - lastCloudHydrateMs > 30_000) {
          g.__syomaxCloudSecretsHydrateAttemptMs = Date.now();
          void Promise.allSettled([
            hydrateAssistantApiKeyFromCloudVaultIfMissing(),
            hydratePayPalSecretsFromCloudVaultIfMissing(),
            hydrateMasterCredentialsFromCloudIfMissing(),
          ]);
        }
      }

      // Lightweight health check endpoint for dev/prod parity
      if (url === '/api/health' || url.startsWith('/api/health?')) {
        sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          domain: 'syomax.com',
          uptimeSeconds: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        }, req);
        return;
      }

      if (!isBinaryAsset && !enforceRateLimit(req, res, 'api_global', 400, 60_000)) {
        return;
      }

      // Storage Health & Capacity Endpoint (/api/storage/status) — Platform Admin only
      if (url === '/api/storage/status' || url.startsWith('/api/storage/status?')) {
        if (!requirePlatformAdmin(req, res)) return;
        sendJson(res, 200, {
          success: true,
          ...getStorageSystemMetrics(),
          firestoreQuota: getFirestoreQuotaDiagnostics(),
        }, req);
        return;
      }

        // 0. Handle Persistent Image Storage (/api/images/*)
        const handledByImage = await handleImageApi(req, res, url);
        if (handledByImage) {
          return;
        }

        // 0.0 Handle Persistent Tutorials Database (/api/tutorials*)
        const handledByTutorials = await handleTutorialsApi(req, res, url);
        if (handledByTutorials) {
          return;
        }

        // 0.0b Handle Association Sections Visibility & Ordering (/api/association-sections*)
        const handledByAssocSections = await handleAssociationSectionsApi(req, res);
        if (handledByAssocSections) {
          return;
        }

        // 0.0c Handle Platform Activation Fees, Subscriptions & Ad Payments (/api/platform-payments*)
        const handledByPlatformPayments = await handlePlatformPaymentsApi(req, res);
        if (handledByPlatformPayments) {
          return;
        }

        // 0.0d Handle Platform Support Payment Settings & Donations (/api/platform-support*)
        const handledByPlatformSupport = await handlePlatformSupportApi(req, res);
        if (handledByPlatformSupport) {
          return;
        }

        // 0.0e Handle Platform Setup Service Config & Requests (/api/setup-service*)
        const handledBySetupService = await handleSetupServiceApi(req, res);
        if (handledBySetupService) {
          return;
        }

        // 0.0f Handle PayPal REST API Orders & Verification (/api/paypal*)
        const handledByPayPal = await handlePayPalApi(req, res);
        if (handledByPayPal) {
          return;
        }

        // 0.1 Handle Persistent Polls & Member Voting (/api/polls*)
        const handledByPolls = await handlePollsApi(req, res, url);
        if (handledByPolls) {
          return;
        }

        // 0.2 Handle Persistent Association Settings & Branding (/api/settings*)
        const handledBySettings = await handleSettingsApi(req, res, url);
        if (handledBySettings) {
          return;
        }

        // 0.3 Handle Persistent Donation Campaigns & Contributions (/api/campaigns*)
        const handledByCampaigns = await handleCampaignsApi(req, res, url);
        if (handledByCampaigns) {
          return;
        }

        // 0.3b Handle Persistent Ad Campaigns & Ad Campaign Requests (/api/ad-campaigns* & /api/ad-campaign-requests*)
        const handledByAdCampaigns = await handleAdCampaignsApi(req, res);
        if (handledByAdCampaigns) {
          return;
        }

        // 0.3c Handle Ad Promotion Section Central Config & Audit Logs (/api/ad-promotion*, Super Admin only writes)
        const handledByAdPromotion = await handleAdPromotionApi(req, res);
        if (handledByAdPromotion) {
          return;
        }

        // 0.3d Handle Official SYOMAX Smart Assistant & Knowledge Base (/api/assistant/*)
        const handledByAssistant = await handleAssistantApi(req, res);
        if (handledByAssistant) {
          return;
        }

        // 0.3e Handle Live Dynamic Text & Poster OCR Translation (/api/translate/*)
        const handledByTranslate = await handleTranslateApi(req, res, url);
        if (handledByTranslate) {
          return;
        }

        // 0.4 Handle Visitor Country Detection (/api/geo*)
        const handledByGeo = await handleGeoApi(req, res);
        if (handledByGeo) {
          return;
        }

        // 0.4b Handle Currency Exchange Rates & Conversion (/api/currency*)
        const handledByCurrency = await handleCurrencyApi(req, res);
        if (handledByCurrency) {
          return;
        }

        // 0.5 Handle Multi-Tenant Platform Directory & Management (/api/tenants*)
        const handledByTenants = await handleTenantsApi(req, res);
        if (handledByTenants) {
          return;
        }

        // 0.6 Handle Public Portal Settings Management (/api/portal-settings*)
        const handledByPortalSettings = await handlePortalSettingsApi(req, res);
        if (handledByPortalSettings) {
          return;
        }

        // 0.7 Handle Platform Identity Settings Management (/api/platform-identity* & unified login)
        const handledByPlatformIdentity = await handlePlatformIdentityApi(req, res, url);
        if (handledByPlatformIdentity) {
          return;
        }

        // 0.8 Handle Platform Secondary Admins & Audit Logs (/api/platform-subadmins* & /api/platform-audit-logs*)
        const handledByPlatformSubAdmins = await handlePlatformSubAdminsApi(req, res);
        if (handledByPlatformSubAdmins) {
          return;
        }

        // 0.8b Handle Platform Domain & DNS Management (/api/platform-domains*, Super Admin only)
        const handledByDomains = await handleDomainsApi(req, res, url);
        if (handledByDomains) {
          return;
        }

        // 0.9 Handle Dynamic UI Elements & Visibility Settings (/api/ui-elements* & /api/visibility-settings*)
        const handledByUIElements = await handleUIElementsApi(req, res);
        if (handledByUIElements) {
          return;
        }

        // 0.10 Handle Official Stamp, Signature & Card Settings (/api/card-settings*)
        const handledByCardSettings = await handleCardSettingsApi(req, res);
        if (handledByCardSettings) {
          return;
        }

        // 0.11 Handle Persistent Tenant Records (/api/tenant-records*)
        const handledByTenantRecords = await handleTenantRecordsApi(req, res);
        if (handledByTenantRecords) {
          return;
        }

        // 1. Handle Persistent Video Object Storage & Streaming (/api/videos/*)
        const handledByVideo = await handleVideoApi(req, res, url);
        if (handledByVideo) {
          return;
        }

        // 2. Handle Persistent Activities Database (/api/activities*)
        const handledByActivities = await handleActivitiesApi(req, res, url);
        if (handledByActivities) {
          return;
        }

        // 3. Handle Persistent Sub-Admins Database (/api/subadmins*)
        const handledBySubAdmins = await handleSubAdminsApi(req, res);
        if (handledBySubAdmins) {
          return;
        }

        const verifiedCaller = resolveVerifiedCaller(req);
        const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
        const tenantId = normalizeTenantId(
          headerTenant || (verifiedCaller?.tenantId && verifiedCaller.tenantId !== '*' ? verifiedCaller.tenantId : '')
        );

        // Route: /api/operations*
        if (url.startsWith('/api/operations')) {
          const section: AdminSectionKey = 'operations';

          // GET /api/operations -> Requires verified admin/sub_admin canView permission
          if (req.method === 'GET') {
            const caller = requireTenantAdmin(req, res, tenantId, {
              section,
              action: 'canView',
            });
            if (!caller) return;

            const canEdit = hasTenantSectionPermission(caller, section, 'canEdit');
            const canAdd = hasTenantSectionPermission(caller, section, 'canAdd');
            const canDelete = hasTenantSectionPermission(caller, section, 'canDelete');
            const db = await reconcileTenantRecordsFromCloudFirestore(tenantId, false);

            sendJson(res, 200, {
              success: true,
              status: 'ok',
              canView: true,
              canEdit,
              canAdd,
              canDelete,
              operations: db.operations,
            }, req);
            return;
          }

          // POST /api/operations -> Strictly append-only creation with per-tenant write lock, idempotency & collision-free unique ID
          if (req.method === 'POST') {
            const body = await readLargeJsonBody(req);
            const resolvedTenant = normalizeTenantId(body?.tenantId || body?.associationId || tenantId);
            const caller = requireTenantAdmin(req, res, resolvedTenant, {
              section,
              action: 'canAdd',
            });
            if (!caller) return;
            const sanitizedOp = offloadEmbeddedMediaDeep(body, `op_${resolvedTenant}`);
            const rawIdemKey = String(
              req.headers['x-idempotency-key'] ||
                sanitizedOp?.clientRequestId ||
                sanitizedOp?.idempotencyKey ||
                ''
            ).trim();

            const result = await withTenantWriteLock(`ops:${resolvedTenant}`, async () => {
              const db = await reconcileTenantRecordsFromCloudFirestore(resolvedTenant, false);

              // Idempotency guard: prevent duplicate financial records under concurrent retries / double-clicks
              if (rawIdemKey) {
                const cachedIdem = getIdempotentOperation(resolvedTenant, rawIdemKey);
                if (cachedIdem) {
                  return {
                    deduplicated: true,
                    persistedOp: cachedIdem.operation,
                    savedDb: db,
                  };
                }
                const existingByKey = (Array.isArray(db.operations) ? db.operations : []).find(
                  (o: any) => o && (o.clientRequestId === rawIdemKey || o.idempotencyKey === rawIdemKey)
                );
                if (existingByKey) {
                  recordIdempotentOperation(resolvedTenant, rawIdemKey, existingByKey);
                  return {
                    deduplicated: true,
                    persistedOp: existingByKey,
                    savedDb: db,
                  };
                }
              }

              const nowIso = new Date().toISOString();
              const existingOpIds = new Set(
                (Array.isArray(db.operations) ? db.operations : [])
                  .map((o: any) => (o && o.id ? String(o.id) : ''))
                  .filter(Boolean)
              );
              const generateUniqueOpId = () => `op-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
              const rawRequestedId =
                typeof sanitizedOp.id === 'string' && sanitizedOp.id.trim() ? sanitizedOp.id.trim() : '';
              const id = !rawRequestedId || existingOpIds.has(rawRequestedId)
                ? generateUniqueOpId()
                : rawRequestedId;

              const newOperation = {
                ...sanitizedOp,
                id,
                ...(rawIdemKey ? { clientRequestId: rawIdemKey } : {}),
                tenantId: resolvedTenant,
                associationId: resolvedTenant,
                createdAt: sanitizedOp.createdAt || nowIso,
                updatedAt: nowIso,
                _updatedAt: nowIso,
              };

              if (Array.isArray(db.deletedOperationIds) && db.deletedOperationIds.includes(id)) {
                db.deletedOperationIds = db.deletedOperationIds.filter((delId: string) => delId !== id);
              }
              db.operations = [newOperation, ...(Array.isArray(db.operations) ? db.operations : [])];

              const savedDb = await writeSingleOperationToDiskAndCloud(db, resolvedTenant, id);
              bumpTenantProjectionVersion(resolvedTenant);
              const persistedOp = savedDb.operations.find((o: any) => o && o.id === id) || newOperation;
              if (rawIdemKey) {
                recordIdempotentOperation(resolvedTenant, rawIdemKey, persistedOp);
              }
              return { deduplicated: false, persistedOp, savedDb };
            });

            sendJson(res, result.deduplicated ? 200 : 201, {
              success: true,
              status: 'ok',
              deduplicated: result.deduplicated,
              message: result.deduplicated
                ? 'Duplicate operation request safely deduplicated'
                : 'Operation creation authorized and persisted to database',
              operation: result.persistedOp,
              operations: result.savedDb.operations,
              contributions: result.savedDb.contributions,
            }, req);
            return;
          }

          // PUT or PATCH /api/operations/:id -> Strictly Requires verified canEdit (serialized per tenant)
          if (req.method === 'PUT' || req.method === 'PATCH') {
            const body = await readLargeJsonBody(req);
            if (!body || (!body.id && !body.updatedData)) {
              sendJson(res, 400, {
                error: 'Bad Request: Missing operation ID or update payload',
                statusCode: 400,
              }, req);
              return;
            }

            const resolvedTenant = normalizeTenantId(
              body?.tenantId || body?.updatedData?.tenantId || tenantId
            );
            const caller = requireTenantAdmin(req, res, resolvedTenant, {
              section,
              action: 'canEdit',
            });
            if (!caller) return;

            const sanitizedUpdates = offloadEmbeddedMediaDeep(body.updatedData || body, `op_${resolvedTenant}`);
            const targetId = body.id || url.replace('/api/operations/', '').split('?')[0];

            const savedDb = await withTenantWriteLock(`ops:${resolvedTenant}`, async () => {
              const db = await reconcileTenantRecordsFromCloudFirestore(resolvedTenant, false);
              const idx = db.operations.findIndex((o: any) => o && o.id === targetId);
              if (idx < 0) return db;
              const nowIso = new Date().toISOString();
              const updatedOp = {
                ...db.operations[idx],
                ...sanitizedUpdates,
                id: targetId,
                tenantId: resolvedTenant,
                associationId: resolvedTenant,
                updatedAt: nowIso,
                _updatedAt: nowIso,
              };
              db.operations[idx] = updatedOp;

              // Also keep any linked MemberContribution in sync
              db.contributions = (db.contributions || []).map((c: any) => {
                if (c && (c.financialOperationId === targetId || c.id === `contrib-op-${targetId}`)) {
                  return {
                    ...c,
                    amount: Number(updatedOp.amount) || c.amount,
                    date: updatedOp.date || c.date,
                    paymentMethod: updatedOp.paymentMethod || c.paymentMethod,
                    notes: updatedOp.description
                      ? `${updatedOp.title} - ${updatedOp.description}`
                      : updatedOp.title || c.notes,
                    tenantId: resolvedTenant,
                    associationId: resolvedTenant,
                    updatedAt: nowIso,
                    _updatedAt: nowIso,
                  };
                }
                return c;
              });

              const nextSaved = await writeSingleOperationToDiskAndCloud(db, resolvedTenant, targetId);
              bumpTenantProjectionVersion(resolvedTenant);
              return nextSaved;
            });

            sendJson(res, 200, {
              success: true,
              status: 'ok',
              message: 'In-place operation update authorized and persisted to database',
              id: targetId,
              updatedData: sanitizedUpdates,
              operations: savedDb.operations,
              contributions: savedDb.contributions,
            }, req);
            return;
          }

          // DELETE /api/operations/:id -> Strictly Requires verified canDelete (serialized per tenant)
          if (req.method === 'DELETE') {
            const caller = requireTenantAdmin(req, res, tenantId, {
              section,
              action: 'canDelete',
            });
            if (!caller) return;

            const targetId = decodeURIComponent(url.replace('/api/operations/', '').split('?')[0]);
            const delOutcome = await withTenantWriteLock(`ops:${tenantId}`, async () => {
              let savedDb = await reconcileTenantRecordsFromCloudFirestore(tenantId, false);
              if (targetId) {
                const opToDelete = savedDb.operations.find((o: any) => o && o.id === targetId);
                const isLinkedToProtectedContribution =
                  targetId.startsWith('op-fee-') ||
                  targetId.startsWith('op-camp-') ||
                  (savedDb.contributions || []).some(
                    (c: any) =>
                      c &&
                      (c.financialOperationId === targetId ||
                        (opToDelete?.memberId && c.id === `contrib-fee-${opToDelete.memberId}`)) &&
                      (c.category === 'membership_fee' ||
                        String(c.id).startsWith('contrib-fee-') ||
                        String(c.id).startsWith('contrib-don-'))
                  );

                if (isLinkedToProtectedContribution && caller.role !== 'master_super_admin') {
                  return { forbidden: true as const, savedDb };
                }

                savedDb.deletedOperationIds = Array.from(new Set([...(savedDb.deletedOperationIds || []), targetId]));
                savedDb.operations = savedDb.operations.filter((o: any) => o && o.id !== targetId);

                if (caller.role === 'master_super_admin') {
                  const linkedContribIds = (savedDb.contributions || [])
                    .filter(
                      (c: any) =>
                        c &&
                        (c.financialOperationId === targetId ||
                          c.id === `contrib-op-${targetId}` ||
                          (opToDelete?.memberId && c.id === `contrib-fee-${opToDelete.memberId}`))
                    )
                    .map((c: any) => c.id);
                  savedDb.deletedContributionIds = Array.from(
                    new Set([...(savedDb.deletedContributionIds || []), `contrib-op-${targetId}`, ...linkedContribIds])
                  );
                  savedDb.contributions = (savedDb.contributions || []).filter(
                    (c: any) => c && !linkedContribIds.includes(c.id) && c.id !== `contrib-op-${targetId}`
                  );
                  savedDb = await writeTenantRecordsToDiskAndCloud(savedDb, tenantId, new Set(['operations', 'contributions']));
                } else {
                  savedDb = await writeTenantRecordsToDiskAndCloud(savedDb, tenantId, new Set(['operations']));
                }
                bumpTenantProjectionVersion(tenantId);
              }
              return { forbidden: false as const, savedDb };
            });

            if (delOutcome.forbidden) {
              sendJson(res, 403, {
                success: false,
                errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
                error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
              }, req);
              return;
            }

            sendJson(res, 200, {
              success: true,
              status: 'ok',
              message: 'Operation deletion authorized and persisted to database',
              operations: delOutcome.savedDb.operations,
              contributions: delOutcome.savedDb.contributions,
            }, req);
            return;
          }
        }

        // Route: /api/permissions/verify -> Verified Bearer RBAC check
        if (url.startsWith('/api/permissions/verify') && req.method === 'POST') {
          if (!verifiedCaller) {
            sendJson(res, 401, { allowed: false, error: 'Unauthorized', statusCode: 401 }, req);
            return;
          }
          const body = await readLargeJsonBody(req);
          const { section, action } = body;
          if (!section || !action) {
            sendJson(res, 400, { error: 'Missing section or action' }, req);
            return;
          }

          const allowed = hasTenantSectionPermission(
            verifiedCaller,
            section as AdminSectionKey,
            action as 'canView' | 'canAdd' | 'canEdit' | 'canDelete'
          );
          if (!allowed) {
            sendJson(res, 403, {
              allowed: false,
              error: 'Access Denied (403 Forbidden): غير مصرح لك بهذا الإجراء.',
              statusCode: 403,
            }, req);
            return;
          }

          sendJson(res, 200, {
            allowed: true,
            statusCode: 200,
          }, req);
          return;
        }

        if (!res.writableEnded) {
          sendJson(res, 404, {
            success: false,
            error: `مسار واجهة البرمجة غير موجود (${url})`,
          });
        }
        } catch (err: any) {
          console.error('[API Middleware Error]:', err);
          if (!res.writableEnded) {
            sendJson(res, 500, {
              success: false,
              error: err?.message || 'حدث خطأ داخلي في الخادم أثناء معالجة الطلب.',
            });
          }
        }
    });
  };

  return {
    name: 'association-rbac-api-middleware',
    configureServer(server) {
      server.middlewares.use(apiMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(apiMiddleware);
    },
    transformIndexHtml(html, ctx) {
      // Inject per-route SEO tags during live dev requests while leaving `vite build` output pristine for server.ts
      if (!ctx?.server) return html;
      const reqUrl = ctx.originalUrl || ctx.path || '/';
      return injectSeoIntoHtml(html, reqUrl);
    },
  };
}
export const apiPlugin = associationApiPlugin;

