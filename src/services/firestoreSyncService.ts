import { 
  db, 
  auth, 
  storage, 
  saveToFirestore, 
  getFromFirestore, 
  getAllFromFirestore, 
  deleteFromFirestore,
  getFreshDocSnap,
  getFreshQuerySnap,
  uploadToFirebaseStorage,
  BOOTSTRAP_ADMIN_EMAIL,
  isClientFirestoreQuotaCoolingDown,
  isFirestoreQuotaError,
  markClientFirestoreQuotaExhausted
} from '../firebase';
import { 
  doc, 
  collection, 
  getDocs, 
  setDoc, 
  deleteDoc, 
  query, 
  where,
  getDoc,
  serverTimestamp
} from 'firebase/firestore';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  ActivityItem,
  AssociationSettings,
  FinancialOperation,
  Member,
  BoardMember,
  DonationCampaign,
  Poll,
  UIElementConfig,
  SubAdmin,
  MemberContribution,
  CampaignContribution
} from '../types';
import { normalizeAssociationDomains } from '../utils/associationDomains';

/**
 * Service to manage seamless bi-directional synchronization with Cloud Firestore
 */
class FirestoreSyncService {
  private isInitialized = false;
  private currentUser: User | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      onAuthStateChanged(auth, (user) => {
        this.currentUser = user;
        if (user) {
          console.log(`[Firebase Auth] Logged in user: ${user.email} (${user.uid})`);
          this.ensureUserProfile(user).catch(console.error);
        } else {
          console.log('[Firebase Auth] User signed out / anonymous.');
        }
      });
    }
  }

  public getCurrentUser(): User | null {
    return this.currentUser;
  }

  private static readonly SECRET_KEYS = new Set([
    'passwordHash',
    'passwordSalt',
    'plainPassword',
    'password',
    'adminPin',
    'clientSecret',
    'apiKey',
    'apiSecret',
    'hostingerPassword',
    'isAdmin',
  ]);

  private static readonly ACTIVITY_KEYS = new Set([
    'id', 'tenantId', 'associationId', 'ownerUid', 'title', 'description',
    'date', 'category', 'location', 'spentAmount', 'beneficiariesCount',
    'coverImage', 'galleryImages', 'images', 'videoUrl', 'videoUrls',
    'videoMetadata', 'financialOperationId', 'spentAmountZeroExplicit',
    'isFeatured', 'isActive', '_updatedAt', 'createdAt', 'updatedAt',
  ]);

  private static readonly TUTORIAL_KEYS = new Set([
    'id', 'tenantId', 'title', 'description', 'sourceType', 'videoUrl',
    'coverImage', 'thumbnailUrl', 'originalFilename', 'fileSize', 'duration',
    'aspectRatio', 'order', 'isActive', 'addedBy', '_updatedAt',
    'createdAt', 'updatedAt',
  ]);

  private static readonly SETTING_KEYS = new Set([
    'id', 'tenantId', 'ownerUid', 'associationName', 'name', 'nameFr', 'nameEn',
    'tagline', 'description', 'logoUrl', 'coverUrl', 'bannerImageUrl',
    'primaryColor', 'themeColors', 'ribBank', 'iban', 'ibanBank', 'bankName', 'phone', 'whatsapp',
    'email', 'address', 'city', 'country', 'currency', 'defaultLanguage',
    'facebookUrl', 'instagramUrl', 'youtubeUrl', 'websiteUrl',
    'associationDomains', 'enablePublicDonations', 'legalDocument', 'monthlyFee', 'registrationFee',
    'annualFee', 'membershipFee', 'campaigns', 'removedIds', 'tutorials',
    'registrationFields', 'stampUrl', 'signatureUrl', 'presidentName',
    'cardTemplate', 'cardTitle', 'cardSubtitle', 'cardFooter', 'showQrCode',
    'showStamp', 'showSignature', 'isCustomized', 'scope', 'lastUpdated',
    '_updatedAt', 'createdAt', 'updatedAt',
  ]);

  private static readonly PORTAL_SETTING_KEYS = new Set([
    'id', 'title', 'subtitle', 'bannerUrl', 'logoUrl', 'platformLogo', 'donationsCover',
    'visibility', 'texts', 'theme', 'watchVideosColors',
    'tutorials', 'isCustomized', 'scope',
    'lastUpdated', 'updatedBy', '_updatedAt', 'createdAt', 'updatedAt',
  ]);

  private static readonly PLATFORM_IDENTITY_KEYS = new Set([
    'id', 'platformName', 'platformLogo', 'logo', 'whatsapp',
    'whatsappNumber', 'associationsWhatsapp', 'hasCustomPin',
    'updatedBy', '_updatedAt', 'createdAt', 'updatedAt',
  ]);

  private static readonly CAMPAIGN_KEYS = new Set([
    'id', 'tenantId', 'associationId', 'associationName', 'ownerUid',
    'title', 'description', 'targetProject', 'targetAmount', 'collectedAmount',
    'progressPercentage', 'status', 'coverImage', 'videoUrl',
    'startDate', 'endDate', 'allowOverfunding', 'isVisibleOnStore',
    '_updatedAt', 'createdAt', 'updatedAt',
  ]);

  private stripSecretsDeep(value: any): any {
    if (Array.isArray(value)) {
      return value.map((item) => this.stripSecretsDeep(item));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(value)) {
        if (FirestoreSyncService.SECRET_KEYS.has(k) || v === undefined) continue;
        out[k] = this.stripSecretsDeep(v);
      }
      return out;
    }
    return value;
  }

  private filterAllowedFields(
    raw: Record<string, any>,
    allowedKeys: Set<string>
  ): Record<string, any> {
    const clean = this.stripSecretsDeep(raw);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(clean)) {
      if (!allowedKeys.has(k)) continue;
      if (v === undefined || v === null) continue;
      out[k] = v;
    }
    return out;
  }

  private syncedDocFingerprints = new Map<string, string>();
  private ensuredProfileUids = new Set<string>();
  private static readonly VOLATILE_FP_KEYS = new Set([
    '_updatedAt',
    'updatedAt',
    'createdAt',
    'lastSyncedAt',
    'ownerUid',
    'donorUid',
    'actorUid',
    '__v',
  ]);

  private canonicalizeForFingerprint(val: any): any {
    if (val === null || val === undefined) return null;
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map((x) => this.canonicalizeForFingerprint(x));
    const sorted: Record<string, any> = {};
    for (const k of Object.keys(val).sort()) {
      if (FirestoreSyncService.VOLATILE_FP_KEYS.has(k)) continue;
      if (val[k] === undefined) continue;
      sorted[k] = this.canonicalizeForFingerprint(val[k]);
    }
    return sorted;
  }

  private computeFingerprint(data: any): string {
    try {
      return JSON.stringify(this.canonicalizeForFingerprint(this.stripSecretsDeep(data)));
    } catch {
      return '';
    }
  }

  private isFingerprintUnchanged(key: string, fp: string): boolean {
    return Boolean(fp) && this.syncedDocFingerprints.get(key) === fp;
  }

  private rememberFingerprint(key: string, fp: string): void {
    if (!fp) return;
    if (this.syncedDocFingerprints.size >= 4000 && !this.syncedDocFingerprints.has(key)) {
      const oldest = this.syncedDocFingerprints.keys().next().value;
      if (oldest !== undefined) this.syncedDocFingerprints.delete(oldest);
    }
    this.syncedDocFingerprints.set(key, fp);
  }

  private getVerifiedUid(): string | null {
    if (isClientFirestoreQuotaCoolingDown()) return null;
    const user = auth.currentUser;
    if (!user || !user.emailVerified) return null;
    return user.uid;
  }

  /**
   * Returns the signed-in Firebase UID for tenant-scoped collections whose Firestore Security Rules
   * authorize either verified Super Admins or bound association Firebase Auth accounts
   * (`isBoundTenantAdminByTenantDoc(tenantId)` does not require `email_verified`).
   */
  private getTenantWritableUid(): string | null {
    if (isClientFirestoreQuotaCoolingDown()) return null;
    const user = auth.currentUser;
    if (!user || !user.uid) return null;
    return user.uid;
  }

  /**
   * Ensures the user document in Firestore contains their role and profile metadata.
   * Skips redundant writes when the profile is already up to date.
   */
  public async ensureUserProfile(
    user: User,
    extra?: { displayName?: string; role?: string; tenantId?: string; username?: string }
  ): Promise<void> {
    if (!user.emailVerified || isClientFirestoreQuotaCoolingDown()) return;
    const hasExtraUpdates = Boolean(extra?.displayName || extra?.username || extra?.tenantId);
    if (!hasExtraUpdates && this.ensuredProfileUids.has(user.uid)) {
      return;
    }
    try {
      const userRef = doc(db, 'users', user.uid);
      const userSnap = await getDoc(userRef);
      const isSuper = user.email === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified;
      const resolvedRole = isSuper ? 'admin' : 'member';
      const resolvedName =
        (extra?.displayName || user.displayName || user.email?.split('@')[0] || 'User').slice(0, 160);

      if (!userSnap.exists()) {
        const createPayload: Record<string, any> = {
          uid: user.uid,
          email: (user.email || '').slice(0, 254),
          displayName: resolvedName,
          role: resolvedRole,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (extra?.username) createPayload.username = extra.username.slice(0, 100);
        if (extra?.tenantId) createPayload.tenantId = extra.tenantId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
        await setDoc(userRef, createPayload);
      } else {
        const existingData = userSnap.data() || {};
        const nextEmail = existingData.email || user.email || '';
        const nextDisplayName = (extra?.displayName || existingData.displayName || resolvedName).slice(0, 160);
        const nextRole = isSuper ? 'admin' : existingData.role || 'member';
        const nextUsername = extra?.username || existingData.username ? String(extra?.username || existingData.username).slice(0, 100) : undefined;
        const alreadyUpToDate =
          existingData.uid === user.uid &&
          existingData.email === nextEmail &&
          existingData.displayName === nextDisplayName &&
          existingData.role === nextRole &&
          (existingData.username || undefined) === nextUsername;
        if (alreadyUpToDate) {
          this.ensuredProfileUids.add(user.uid);
          return;
        }
        const updatePayload: Record<string, any> = {
          uid: existingData.uid || user.uid,
          email: nextEmail,
          displayName: nextDisplayName,
          role: nextRole,
          createdAt: existingData.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (nextUsername) {
          updatePayload.username = nextUsername;
        }
        if (existingData.tenantId) {
          updatePayload.tenantId = existingData.tenantId;
        }
        await setDoc(userRef, updatePayload);
      }
      this.ensuredProfileUids.add(user.uid);
    } catch (e) {
      if (isFirestoreQuotaError(e)) {
        markClientFirestoreQuotaExhausted(e);
      }
      console.warn('[Firestore] Could not sync user profile record:', e);
    }
  }

  /**
   * Firebase Authentication login
   */
  public async loginWithEmail(email: string, pass: string): Promise<User> {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), pass);
    await this.ensureUserProfile(cred.user);
    return cred.user;
  }

  /**
   * Firebase Authentication registration
   */
  public async registerWithEmail(email: string, pass: string, displayName?: string): Promise<User> {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), pass);
    if (displayName && displayName.trim()) {
      try {
        await updateProfile(cred.user, { displayName: displayName.trim() });
      } catch {}
    }
    await this.ensureUserProfile(cred.user, { displayName: displayName?.trim() });
    return cred.user;
  }

  /**
   * Synchronizes an already-authenticated platform session with Firebase Authentication
   * only when explicit user credentials are provided (never falls back to static passwords).
   */
  public async syncPlatformSessionWithFirebaseAuth(params: {
    username: string;
    password?: string;
    fullName?: string;
    role: 'admin' | 'tenant_admin' | 'member';
    tenantId?: string;
    firebaseEmail?: string;
  }): Promise<User | null> {
    if (typeof window === 'undefined') return null;
    try {
      // Never replace an already-verified Google Firebase Auth session (e.g. Bootstrap Super Admin)
      if (
        auth.currentUser?.emailVerified &&
        auth.currentUser.providerData?.some((p) => p?.providerId === 'google.com')
      ) {
        return auth.currentUser;
      }
      const rawUser = (params.username || '').trim().toLowerCase();
      const rawPass = (params.password || '').trim();
      const serverEmail = (params.firebaseEmail || '').trim().toLowerCase();
      if ((!rawUser && !serverEmail) || !rawPass) return null;

      let firebasePass = rawPass;
      if (firebasePass.length < 6) {
        if (params.tenantId && window.crypto?.subtle) {
          const buf = await window.crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(String(params.tenantId))
          );
          const hex = Array.from(new Uint8Array(buf))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('')
            .slice(0, 6);
          firebasePass = `sx_${hex}_${rawPass}`;
        }
        if (firebasePass.length < 6) return null;
      }

      if (serverEmail) {
        try {
          const cred = await signInWithEmailAndPassword(auth, serverEmail, firebasePass);
          const user = cred.user;
          await this.ensureUserProfile(user, {
            displayName: params.fullName,
            tenantId: params.tenantId,
            username: rawUser || serverEmail,
          });
          return user;
        } catch (err) {
          console.warn('[Firebase Auth] Scoped account sign-in notice:', err);
          return null;
        }
      }

      const safeHandle = rawUser.replace(/[^a-z0-9._-]/g, (ch) => `u${ch.charCodeAt(0).toString(16)}`);
      const syntheticEmail = rawUser.includes('@') ? rawUser : `${safeHandle}@users.aljana.org`;

      let user: User | null = null;
      try {
        const cred = await signInWithEmailAndPassword(auth, syntheticEmail, firebasePass);
        user = cred.user;
      } catch (signInErr: any) {
        const code = String(signInErr?.code || '');
        if (
          code.includes('user-not-found') ||
          code.includes('invalid-credential') ||
          code.includes('invalid-login-credentials')
        ) {
          try {
            const created = await createUserWithEmailAndPassword(auth, syntheticEmail, firebasePass);
            user = created.user;
            if (params.fullName) {
              await updateProfile(user, { displayName: params.fullName }).catch(() => {});
            }
          } catch {
            // Account already exists with a different password or cannot be auto-created
          }
        }
      }

      if (user) {
        await this.ensureUserProfile(user, {
          displayName: params.fullName,
          tenantId: params.tenantId,
          username: rawUser,
        });
      }
      return user;
    } catch (err) {
      console.warn('[Firebase Auth] Platform session sync notice:', err);
      return null;
    }
  }

  /**
   * Firebase Authentication logout
   */
  public async logout(): Promise<void> {
    await signOut(auth);
  }

  // ==========================================
  // ACTIVITIES SYNC (SAFE UPSERT — NO BLIND DELETIONS)
  // ==========================================
  public async syncActivitiesToFirestore(tenantId: string, activities: ActivityItem[]): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = (tenantId || 'tenant_nour').replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const col = collection(db, 'activities');
      const nowIso = new Date().toISOString();

      for (const act of activities || []) {
        if (isClientFirestoreQuotaCoolingDown()) return false;
        if (!act || !act.id) continue;
        const docId = `${cleanTenant}_${act.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
        const fpKey = `activities/${docId}`;
        const { proofDocumentUrl: _docUrl, proofAttachment: _att, ...publicAct } = act as any;
        const filtered = this.filterAllowedFields(publicAct, FirestoreSyncService.ACTIVITY_KEYS);
        const baseFields: Record<string, any> = {
          ...filtered,
          id: String(act.id).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160),
          tenantId: cleanTenant,
          title: String(filtered.title || 'نشاط الجمعية').slice(0, 300),
          date: String(filtered.date || nowIso.slice(0, 10)).slice(0, 64),
          isActive: typeof filtered.isActive === 'boolean' ? filtered.isActive : true,
        };
        const fp = this.computeFingerprint(baseFields);
        if (this.isFingerprintUnchanged(fpKey, fp)) continue;

        const docRef = doc(col, docId);
        const existingSnap = await getDoc(docRef).catch(() => null);
        const existingData = existingSnap?.exists() ? existingSnap.data() : null;
        if (existingData && this.computeFingerprint(this.filterAllowedFields(existingData, FirestoreSyncService.ACTIVITY_KEYS)) === fp) {
          this.rememberFingerprint(fpKey, fp);
          continue;
        }

        const payload: Record<string, any> = {
          ...baseFields,
          ownerUid: existingData?.ownerUid || uid,
          _updatedAt: nowIso,
          createdAt: existingData?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        await setDoc(docRef, payload);
        this.rememberFingerprint(fpKey, fp);
      }

      return true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) markClientFirestoreQuotaExhausted(err);
      console.warn('[Firestore] Sync activities error:', err);
      return false;
    }
  }

  public async fetchActivitiesFromFirestore(tenantId: string): Promise<ActivityItem[]> {
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const col = collection(db, 'activities');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const items: ActivityItem[] = [];
      snap.forEach(d => {
        const { proofDocumentUrl: _docUrl, proofAttachment: _att, ...publicData } = d.data() as any;
        items.push(publicData as ActivityItem);
      });
      return items;
    } catch (err) {
      console.warn('[Firestore] Fetch activities error:', err);
      return [];
    }
  }

  public async deleteActivityFromFirestore(
    tenantId: string,
    activityId: string,
    remainingActivities?: ActivityItem[],
    deletedActivityIds?: string[]
  ): Promise<boolean> {
    const uid = this.getTenantWritableUid();
    if (!uid) return false;
    try {
      const rawTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const cleanTenant = rawTenant.replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const primaryDocId = `${cleanTenant}_${activityId}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
      const tasks: Promise<any>[] = [deleteDoc(doc(db, 'activities', primaryDocId))];
      if (cleanTenant === 'tenant_nour') {
        const portalDocId = `portal_${activityId}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
        if (portalDocId !== primaryDocId) {
          tasks.push(deleteDoc(doc(db, 'activities', portalDocId)).catch(() => {}));
        }
      }
      if (Array.isArray(deletedActivityIds)) {
        const nowIso = new Date().toISOString();
        const uniqueDeleted = Array.from(new Set([...deletedActivityIds, activityId].filter(Boolean)));
        tasks.push(
          setDoc(
            doc(db, 'settings', `${cleanTenant}_activities_meta`),
            {
              tenantId: cleanTenant,
              lastUpdated: nowIso,
              _updatedAt: nowIso,
              count: Array.isArray(remainingActivities) ? remainingActivities.length : undefined,
              deletedActivityIds: uniqueDeleted,
              ownerUid: uid,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {})
        );
      }
      await Promise.all(tasks);
      return true;
    } catch (err) {
      console.warn('[Firestore] Delete activity notice:', err);
      return false;
    }
  }

  // ==========================================
  // SETTINGS & UI ELEMENTS SYNC
  // ==========================================
  public async saveSettingsToFirestore(tenantId: string, settings: AssociationSettings): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = (tenantId || 'tenant_nour').replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const cleanRibBank = (settings?.ribBank && String(settings.ribBank).trim()) || '011 780 0000 123456789012 45';
      const cleanIbanBank =
        typeof (settings as any)?.ibanBank === 'string'
          ? (settings as any).ibanBank.trim()
          : typeof (settings as any)?.iban === 'string'
            ? (settings as any).iban.trim()
            : '';
      const cleanBankName = (settings?.bankName && String(settings.bankName).trim()) || 'التجاري وفا بنك / Attijariwafa Bank';
      const nowIso = new Date().toISOString();

      const filtered = this.filterAllowedFields(
        {
          ...(settings as any),
          ribBank: cleanRibBank,
          ibanBank: cleanIbanBank,
          bankName: cleanBankName,
          associationDomains: normalizeAssociationDomains(settings?.associationDomains),
        },
        FirestoreSyncService.SETTING_KEYS
      );
      const fpKey = `settings/${cleanTenant}`;
      const fp = this.computeFingerprint({ ...filtered, id: cleanTenant, tenantId: cleanTenant });
      if (this.isFingerprintUnchanged(fpKey, fp)) {
        return true;
      }

      const docRef = doc(db, 'settings', cleanTenant);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;

      const payload: Record<string, any> = {
        ...filtered,
        id: cleanTenant,
        tenantId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(docRef, payload);
      this.rememberFingerprint(fpKey, fp);
      return true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) markClientFirestoreQuotaExhausted(err);
      console.warn('[Firestore] Save settings error:', err);
      return false;
    }
  }

  public async fetchSettingsFromFirestore(tenantId: string): Promise<AssociationSettings | null> {
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const docRef = doc(db, 'settings', cleanTenant);
      const snap = await getFreshDocSnap(docRef);
      if (snap.exists()) {
        const data = snap.data() as AssociationSettings;
        return {
          ...data,
          ribBank: (data?.ribBank && String(data.ribBank).trim()) || '011 780 0000 123456789012 45',
          ibanBank:
            typeof (data as any)?.ibanBank === 'string'
              ? (data as any).ibanBank.trim()
              : typeof (data as any)?.iban === 'string'
                ? (data as any).iban.trim()
                : '',
          bankName: (data?.bankName && String(data.bankName).trim()) || 'التجاري وفا بنك / Attijariwafa Bank',
          associationDomains: normalizeAssociationDomains(data?.associationDomains),
        };
      }
      return null;
    } catch (err) {
      console.warn('[Firestore] Fetch settings error:', err);
      return null;
    }
  }

  public async saveUIElementsToFirestore(tenantId: string, elements: UIElementConfig[]): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const docRef = doc(db, 'ui_elements', cleanTenant);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const nowIso = new Date().toISOString();
      const cleanElements = JSON.parse(JSON.stringify(this.stripSecretsDeep(elements || [])));
      await setDoc(docRef, {
        id: cleanTenant,
        tenantId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        elements: cleanElements,
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save UI elements error:', err);
      return false;
    }
  }

  // ==========================================
  // TUTORIALS & VIDEOS SYNC (SAFE UPSERT — NO BLIND DELETIONS)
  // ==========================================
  public async saveTutorialToFirestore(tutorial: any): Promise<boolean> {
    if (!this.getVerifiedUid()) return false;
    try {
      const docId = String(tutorial.id || `tut_${Date.now()}`).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
      const docRef = doc(db, 'tutorials', docId);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const nowIso = new Date().toISOString();

      const filtered = this.filterAllowedFields(tutorial || {}, FirestoreSyncService.TUTORIAL_KEYS);
      await setDoc(docRef, {
        ...filtered,
        id: docId,
        title: String(filtered.title || 'فيديو تعليمي').slice(0, 300),
        videoUrl: String(filtered.videoUrl || '').slice(0, 2048),
        order: typeof filtered.order === 'number' ? filtered.order : 1,
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save tutorial error:', err);
      return false;
    }
  }

  /**
   * Saves the complete ordered list of tutorials to Firestore.
   * NEVER blindly deletes existing tutorial docs (explicit deletions call `deleteTutorialFromFirestore`).
   */
  public async saveAllTutorialsToFirestore(tutorials: any[], lastUpdated?: string, tenantId?: string): Promise<boolean> {
    if (!this.getVerifiedUid()) return false;
    const isMainPortalWatch = (tenantId || '').trim() === 'main_portal_watch_videos';
    const docKey = isMainPortalWatch ? 'main_portal_watch_videos' : 'platform_tutorials';
    const timestamp = lastUpdated || new Date().toISOString();
    const normalized = (Array.isArray(tutorials) ? tutorials : []).map((t, idx) => ({
      ...this.stripSecretsDeep(t || {}),
      order: idx + 1,
      updatedAt: t.updatedAt || timestamp,
    }));

    let savedMaster = false;
    try {
      const portalRef = doc(db, 'portal_settings', docKey);
      const existingPortalSnap = await getDoc(portalRef).catch(() => null);
      const existingCreatedAt = existingPortalSnap?.exists() ? existingPortalSnap.data()?.createdAt : null;
      await setDoc(portalRef, {
        id: docKey,
        tutorials: normalized,
        lastUpdated: timestamp,
        isCustomized: true,
        scope: docKey,
        _updatedAt: timestamp,
        createdAt: existingCreatedAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      savedMaster = true;
    } catch (err) {
      console.warn(`[Firestore] portal_settings/${docKey} save notice:`, err);
    }

    try {
      const settingsRef = doc(db, 'settings', docKey);
      const existingSettingsSnap = await getDoc(settingsRef).catch(() => null);
      const existingCreatedAt = existingSettingsSnap?.exists() ? existingSettingsSnap.data()?.createdAt : null;
      await setDoc(settingsRef, {
        id: docKey,
        tenantId: 'platform',
        tutorials: normalized,
        lastUpdated: timestamp,
        isCustomized: true,
        scope: docKey,
        _updatedAt: timestamp,
        createdAt: existingCreatedAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      savedMaster = true;
    } catch (err) {
      console.warn(`[Firestore] settings/${docKey} save notice:`, err);
    }

    // Sync individual documents for association tutorials without blind deletions
    if (!isMainPortalWatch) {
      try {
        for (const tut of normalized) {
          if (!tut || !tut.id || !tut.videoUrl) continue;
          const tutId = String(tut.id).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
          const tutRef = doc(db, 'tutorials', tutId);
          const existingSnap = await getDoc(tutRef).catch(() => null);
          const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;
          const filtered = this.filterAllowedFields(tut, FirestoreSyncService.TUTORIAL_KEYS);
          await setDoc(tutRef, {
            ...filtered,
            id: tutId,
            title: String(filtered.title || 'فيديو تعليمي').slice(0, 300),
            videoUrl: String(filtered.videoUrl || '').slice(0, 2048),
            order: typeof filtered.order === 'number' ? filtered.order : 1,
            _updatedAt: timestamp,
            createdAt: existingCreatedAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        savedMaster = true;
      } catch (err) {
        console.warn('[Firestore] tutorials collection sync notice:', err);
      }
    }

    return savedMaster;
  }

  public async fetchPlatformTutorialsBundleFromFirestore(tenantId?: string): Promise<{
    tutorials: any[];
    lastUpdated: string;
    isCustomized: boolean;
  } | null> {
    const isMainPortalWatch = (tenantId || '').trim() === 'main_portal_watch_videos';
    const docKey = isMainPortalWatch ? 'main_portal_watch_videos' : 'platform_tutorials';

    // 1. Check authoritative bundle in portal_settings/{docKey}
    try {
      const portalSnap = await getFreshDocSnap(doc(db, 'portal_settings', docKey));
      if (portalSnap.exists()) {
        const data = portalSnap.data();
        if (data && Array.isArray(data.tutorials)) {
          return {
            tutorials: data.tutorials,
            lastUpdated: data.lastUpdated || data._updatedAt || '2020-01-01T00:00:00.000Z',
            isCustomized: data.isCustomized === true,
          };
        }
      }
    } catch (err) {
      console.warn(`[Firestore] Read portal_settings/${docKey} notice:`, err);
    }

    // 2. Fallback to settings/{docKey}
    try {
      const settingsSnap = await getFreshDocSnap(doc(db, 'settings', docKey));
      if (settingsSnap.exists()) {
        const data = settingsSnap.data();
        if (data && Array.isArray(data.tutorials)) {
          return {
            tutorials: data.tutorials,
            lastUpdated: data.lastUpdated || data._updatedAt || '2020-01-01T00:00:00.000Z',
            isCustomized: data.isCustomized === true,
          };
        }
      }
    } catch (err) {
      console.warn(`[Firestore] Read settings/${docKey} notice:`, err);
    }

    // 3. Fallback to individual documents in 'tutorials' collection ONLY for association tutorials
    if (!isMainPortalWatch) {
      try {
        const col = collection(db, 'tutorials');
        const snap = await getFreshQuerySnap(col);
        const list: any[] = [];
        let newestTimestamp = '2020-01-01T00:00:00.000Z';
        snap.forEach((d) => {
          const item = d.data();
          list.push(item);
          const itemTs = item._updatedAt || item.updatedAt || item.createdAt || '';
          if (itemTs > newestTimestamp) {
            newestTimestamp = itemTs;
          }
        });
        if (list.length > 0) {
          list.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
          return {
            tutorials: list,
            lastUpdated: newestTimestamp,
            isCustomized: true,
          };
        }
      } catch (err) {
        console.warn('[Firestore] Fetch tutorials collection notice:', err);
      }
    }

    return null;
  }

  public async fetchTutorialsFromFirestore(tenantId?: string): Promise<any[]> {
    const bundle = await this.fetchPlatformTutorialsBundleFromFirestore(tenantId);
    return bundle ? bundle.tutorials : [];
  }

  public async deleteTutorialFromFirestore(tutorialId: string, tenantId?: string): Promise<void> {
    const isMainPortalWatch = (tenantId || '').trim() === 'main_portal_watch_videos';
    if (isMainPortalWatch) {
      return;
    }
    try {
      const docRef = doc(db, 'tutorials', String(tutorialId));
      await deleteDoc(docRef);
    } catch (err) {
      console.warn('[Firestore] Delete tutorial notice:', err);
    }
  }

  // ==========================================
  // GENERIC TENANT COLLECTION SAFE UPSERT HELPER (NO BLIND DELETIONS)
  // ==========================================
  private async syncTenantCollectionWithDeletions<T extends { id?: string }>(
    collectionName: string,
    tenantId: string,
    items: T[]
  ): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const col = collection(db, collectionName);
      const nowIso = new Date().toISOString();

      const writePromises: Promise<void>[] = [];
      for (const item of items || []) {
        if (isClientFirestoreQuotaCoolingDown()) return false;
        if (!item || !item.id) continue;
        const docId = `${cleanTenant}_${item.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
        const fpKey = `${collectionName}/${docId}`;
        const cleanItem = JSON.parse(JSON.stringify(this.stripSecretsDeep(item)));
        delete cleanItem.createdAt;
        delete cleanItem.updatedAt;
        const previewDoc: Record<string, any> = {
          ...cleanItem,
          id: String(item.id),
          tenantId: cleanTenant,
        };
        if (collectionName === 'operations') {
          previewDoc.type = previewDoc.type || 'income';
          previewDoc.amount = Math.max(0, Number(previewDoc.amount) || 0);
        } else if (collectionName === 'contributions') {
          previewDoc.amount = Math.max(0, Number(previewDoc.amount) || 0);
          previewDoc.status = previewDoc.status || 'completed';
        } else if (collectionName === 'sub_admins') {
          previewDoc.fullName = String(previewDoc.fullName || 'مسؤول مساعد');
          previewDoc.permissions = previewDoc.permissions || {};
        }
        const fp = this.computeFingerprint(previewDoc);
        if (this.isFingerprintUnchanged(fpKey, fp)) continue;

        writePromises.push(
          (async () => {
            if (isClientFirestoreQuotaCoolingDown()) return;
            const ref = doc(col, docId);
            const existingSnap = await getDoc(ref).catch(() => null);
            const existingData = existingSnap?.exists() ? existingSnap.data() : null;
            if (existingData && this.computeFingerprint(existingData) === fp) {
              this.rememberFingerprint(fpKey, fp);
              return;
            }
            const baseDoc: Record<string, any> = {
              ...previewDoc,
              ownerUid: existingData?.ownerUid || uid,
              _updatedAt: (item as any)._updatedAt || (item as any).updatedAt || nowIso,
              createdAt: existingData?.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            await setDoc(ref, baseDoc);
            this.rememberFingerprint(fpKey, fp);
          })()
        );
      }
      if (writePromises.length > 0) {
        await Promise.all(writePromises);
      }

      return true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) markClientFirestoreQuotaExhausted(err);
      console.warn(`[Firestore] Sync ${collectionName} error:`, err);
      return false;
    }
  }

  // ==========================================
  // FINANCIAL OPERATIONS SYNC
  // ==========================================
  public async saveOperationToFirestore(tenantId: string, operation: FinancialOperation): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const docRef = doc(db, 'operations', `${cleanTenant}_${operation.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_'));
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const cleanOp = JSON.parse(JSON.stringify(this.stripSecretsDeep(operation)));
      delete cleanOp.createdAt;
      delete cleanOp.updatedAt;
      await setDoc(docRef, {
        ...cleanOp,
        id: String(operation.id),
        tenantId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        type: cleanOp.type || 'income',
        amount: Math.max(0, Number(cleanOp.amount) || 0),
        _updatedAt: new Date().toISOString(),
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save operation error:', err);
      return false;
    }
  }

  public async syncOperationsToFirestore(tenantId: string, operations: FinancialOperation[]): Promise<boolean> {
    return this.syncTenantCollectionWithDeletions('operations', tenantId, operations);
  }

  public async deleteOperationFromFirestore(tenantId: string, operationId: string): Promise<void> {
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const docRef = doc(db, 'operations', `${cleanTenant}_${operationId}`);
      await deleteDoc(docRef);
    } catch (err) {
      console.warn('[Firestore] Delete operation error:', err);
    }
  }

  public async fetchOperationsFromFirestore(tenantId: string): Promise<FinancialOperation[]> {
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const col = collection(db, 'operations');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const ops: FinancialOperation[] = [];
      snap.forEach(d => ops.push(d.data() as FinancialOperation));
      return ops;
    } catch (err) {
      console.warn('[Firestore] Fetch operations error:', err);
      return [];
    }
  }

  // ==========================================
  // SAFE UPSERT + EXPLICIT DELETION HELPER
  // ==========================================
  private async upsertTenantCollectionWithExplicitDeletions<T extends { id?: string }>(
    collectionName: string,
    tenantId: string,
    items: T[],
    removedIds: string[] = []
  ): Promise<boolean> {
    try {
      const uid = this.getVerifiedUid();
      if (!uid) return false;
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, collectionName);
      const nowIso = new Date().toISOString();
      const removedSet = new Set<string>((removedIds || []).filter(Boolean));

      const writePromises: Promise<void>[] = [];
      for (const item of items || []) {
        if (isClientFirestoreQuotaCoolingDown()) return false;
        if (!item || !item.id || removedSet.has(item.id)) continue;
        const docId = `${cleanTenant}_${item.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
        const fpKey = `${collectionName}/${docId}`;
        const cleanItem = JSON.parse(JSON.stringify(this.stripSecretsDeep(item)));
        delete cleanItem.createdAt;
        delete cleanItem.updatedAt;
        const previewDoc: Record<string, any> = {
          ...cleanItem,
          id: String(item.id),
          tenantId: cleanTenant,
          associationId: (item as any).associationId || cleanTenant,
        };
        if (collectionName === 'members') {
          previewDoc.fullName = String(previewDoc.fullName || 'منخرط');
          previewDoc.status = previewDoc.status || 'active';
        } else if (collectionName === 'board_members') {
          previewDoc.fullName = String(previewDoc.fullName || 'عضو مكتب');
          previewDoc.position = String(previewDoc.position || previewDoc.role || 'عضو المكتب المسير');
        }
        const fp = this.computeFingerprint(previewDoc);
        if (this.isFingerprintUnchanged(fpKey, fp)) continue;

        writePromises.push(
          (async () => {
            if (isClientFirestoreQuotaCoolingDown()) return;
            const ref = doc(col, docId);
            const existingSnap = await getDoc(ref).catch(() => null);
            const existingData = existingSnap?.exists() ? existingSnap.data() : null;
            if (existingData && this.computeFingerprint(existingData) === fp) {
              this.rememberFingerprint(fpKey, fp);
              return;
            }
            const baseDoc: Record<string, any> = {
              ...previewDoc,
              ownerUid: existingData?.ownerUid || uid,
              _updatedAt: (item as any)._updatedAt || (item as any).updatedAt || nowIso,
              createdAt: existingData?.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            await setDoc(ref, baseDoc);
            this.rememberFingerprint(fpKey, fp);
          })()
        );
      }
      if (writePromises.length > 0) {
        await Promise.all(writePromises);
      }

      if (removedSet.size > 0 && !isClientFirestoreQuotaCoolingDown()) {
        const deletions: Promise<void>[] = [];
        for (const remId of removedSet) {
          const docId = `${cleanTenant}_${remId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
          this.syncedDocFingerprints.delete(`${collectionName}/${docId}`);
          deletions.push(deleteDoc(doc(col, docId)).catch(() => {}));
        }
        await Promise.all(deletions);
      }

      return true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) markClientFirestoreQuotaExhausted(err);
      console.warn(`[Firestore] Safe sync ${collectionName} error:`, err);
      return false;
    }
  }

  // ==========================================
  // MEMBERS, BOARD MEMBERS & SUB-ADMINS SYNC
  // ==========================================
  public async syncMembersToFirestore(
    tenantId: string,
    members: Member[],
    removedMemberIds: string[] = []
  ): Promise<boolean> {
    return this.upsertTenantCollectionWithExplicitDeletions('members', tenantId, members, removedMemberIds);
  }

  public async fetchMembersFromFirestore(tenantId: string): Promise<Member[]> {
    if (!auth.currentUser?.emailVerified) return [];
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'members');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const members: Member[] = [];
      snap.forEach(d => members.push(d.data() as Member));
      return members;
    } catch (err) {
      console.warn('[Firestore] Fetch members error:', err);
      return [];
    }
  }

  public async syncBoardMembersToFirestore(
    tenantId: string,
    boardMembers: BoardMember[],
    removedBoardMemberIds: string[] = []
  ): Promise<boolean> {
    return this.upsertTenantCollectionWithExplicitDeletions(
      'board_members',
      tenantId,
      boardMembers,
      removedBoardMemberIds
    );
  }

  public async fetchBoardMembersFromFirestore(tenantId: string): Promise<BoardMember[]> {
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'board_members');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const board: BoardMember[] = [];
      snap.forEach((d) => {
        const data = d.data() as BoardMember;
        if (data && data.id) {
          board.push(data);
        }
      });
      board.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      return board;
    } catch (err) {
      console.warn('[Firestore] Fetch board_members error:', err);
      return [];
    }
  }

  public async syncSubAdminsToFirestore(tenantId: string, subAdmins: SubAdmin[]): Promise<boolean> {
    return this.syncTenantCollectionWithDeletions('sub_admins', tenantId, subAdmins);
  }

  public async fetchSubAdminsFromFirestore(tenantId: string): Promise<SubAdmin[]> {
    if (!auth.currentUser?.emailVerified) return [];
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'sub_admins');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const list: SubAdmin[] = [];
      snap.forEach((d) => {
        const data = d.data() as SubAdmin;
        if (data && data.id) {
          list.push(data);
        }
      });
      return list;
    } catch (err) {
      console.warn('[Firestore] Fetch subAdmins error:', err);
      return [];
    }
  }

  public async deleteSubAdminFromFirestore(tenantId: string, adminId: string): Promise<void> {
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const docRef = doc(db, 'sub_admins', `${cleanTenant}_${adminId}`);
      await deleteDoc(docRef);
    } catch (err) {
      console.warn('[Firestore] Delete subAdmin notice:', err);
    }
  }

  // ==========================================
  // CAMPAIGNS, CONTRIBUTIONS & POLLS SYNC
  // ==========================================
  public async syncCampaignsToFirestore(
    tenantId: string,
    campaigns: DonationCampaign[],
    removedCampaignIds: string[] = []
  ): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = (!tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId).replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const col = collection(db, 'campaigns');
      const nowIso = new Date().toISOString();
      const removedSet = new Set<string>(removedCampaignIds || []);

      for (const camp of campaigns || []) {
        if (isClientFirestoreQuotaCoolingDown()) return false;
        if (!camp || !camp.id || removedSet.has(camp.id)) continue;
        const docId = `${cleanTenant}_${camp.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
        const fpKey = `campaigns/${docId}`;
        const filtered = this.filterAllowedFields(camp as any, FirestoreSyncService.CAMPAIGN_KEYS);
        const validStatus = ['active', 'completed', 'paused'].includes(String(filtered.status))
          ? filtered.status
          : 'active';
        const baseFields: Record<string, any> = {
          ...filtered,
          id: String(camp.id).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160),
          tenantId: cleanTenant,
          associationId: cleanTenant,
          title: String(filtered.title || 'حملة تبرع').slice(0, 300),
          targetAmount: Math.max(0, Number(filtered.targetAmount) || 0),
          collectedAmount: Math.max(0, Number(filtered.collectedAmount) || 0),
          status: validStatus,
          coverImage: camp.coverImage ? String(camp.coverImage).trim().slice(0, 2048) : '',
          videoUrl: camp.videoUrl ? String(camp.videoUrl).trim().slice(0, 2048) : '',
        };
        const fp = this.computeFingerprint(baseFields);
        if (this.isFingerprintUnchanged(fpKey, fp)) continue;

        const docRef = doc(col, docId);
        const existingSnap = await getDoc(docRef).catch(() => null);
        const existingData = existingSnap?.exists() ? existingSnap.data() : null;
        const payload: Record<string, any> = {
          ...baseFields,
          ownerUid: existingData?.ownerUid || uid,
          _updatedAt: nowIso,
          createdAt: existingData?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        await setDoc(docRef, payload);
        this.rememberFingerprint(fpKey, fp);
      }

      if (removedSet.size > 0 && !isClientFirestoreQuotaCoolingDown()) {
        const delPromises: Promise<void>[] = [];
        for (const remId of removedSet) {
          const docId = `${cleanTenant}_${remId}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
          this.syncedDocFingerprints.delete(`campaigns/${docId}`);
          delPromises.push(deleteDoc(doc(col, docId)).catch(() => {}));
        }
        await Promise.all(delPromises);
      }

      try {
        const sanitizedList = JSON.parse(
          JSON.stringify(
            (campaigns || [])
              .filter((c) => c && c.id && !removedSet.has(c.id))
              .map((c) => ({
                ...this.stripSecretsDeep(c),
                coverImage: c.coverImage ? String(c.coverImage).trim() : '',
                videoUrl: c.videoUrl ? String(c.videoUrl).trim() : '',
                tenantId: cleanTenant,
                associationId: cleanTenant,
                updatedAt: c.updatedAt || c.createdAt || nowIso,
              }))
          )
        );
        const bundleKey = `settings/${cleanTenant}_campaigns_bundle`;
        const bundleFp = this.computeFingerprint({
          campaigns: sanitizedList,
          removedIds: Array.from(removedSet).sort(),
        });
        if (!this.isFingerprintUnchanged(bundleKey, bundleFp) && !isClientFirestoreQuotaCoolingDown()) {
          const bundleRef = doc(db, 'settings', `${cleanTenant}_campaigns_bundle`);
          const existingBundleSnap = await getDoc(bundleRef).catch(() => null);
          const existingBundleData = existingBundleSnap?.exists() ? existingBundleSnap.data() : null;
          await setDoc(bundleRef, {
            id: `${cleanTenant}_campaigns_bundle`,
            tenantId: cleanTenant,
            ownerUid: existingBundleData?.ownerUid || uid,
            campaigns: sanitizedList,
            ...(removedSet.size > 0 ? { removedIds: Array.from(removedSet) } : {}),
            lastUpdated: nowIso,
            _updatedAt: nowIso,
            createdAt: existingBundleData?.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          this.rememberFingerprint(bundleKey, bundleFp);
        }
      } catch (bundleErr) {
        if (isFirestoreQuotaError(bundleErr)) markClientFirestoreQuotaExhausted(bundleErr);
        console.warn('[Firestore] Campaigns bundle sync notice:', bundleErr);
      }

      return true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) markClientFirestoreQuotaExhausted(err);
      console.warn('[Firestore] Sync campaigns error:', err);
      return false;
    }
  }

  public async fetchCampaignsFromFirestore(tenantId: string): Promise<DonationCampaign[]> {
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'campaigns');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const [snap, bundleSnap] = await Promise.all([
        getFreshQuerySnap(q).catch(() => null),
        getFreshDocSnap(doc(db, 'settings', `${cleanTenant}_campaigns_bundle`)).catch(() => null),
      ]);

      const removedSet = new Set<string>();
      const byId = new Map<string, DonationCampaign>();

      const seedCovers = new Set([
        'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
        'https://images.unsplash.com/photo-1541544741938-0af808871cc0?auto=format&fit=crop&w=1200&q=80',
        'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1200&q=80',
      ]);

      const mergeItem = (raw: any) => {
        if (!raw || !raw.id || removedSet.has(raw.id)) return;
        const incoming: DonationCampaign = {
          ...raw,
          coverImage: raw.coverImage ? String(raw.coverImage).trim() : '',
          videoUrl: raw.videoUrl && String(raw.videoUrl).trim() ? String(raw.videoUrl).trim() : undefined,
          tenantId: cleanTenant,
          associationId: cleanTenant,
        };
        const existing = byId.get(incoming.id);
        if (!existing) {
          byId.set(incoming.id, incoming);
          return;
        }
        const exTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime() || 0;
        const inTs = new Date(incoming.updatedAt || incoming.createdAt || 0).getTime() || 0;
        const primary = inTs >= exTs ? incoming : existing;
        const secondary = inTs >= exTs ? existing : incoming;
        let resolvedCover = primary.coverImage || secondary.coverImage;
        if (
          (!resolvedCover || seedCovers.has(resolvedCover)) &&
          secondary.coverImage &&
          !seedCovers.has(secondary.coverImage)
        ) {
          resolvedCover = secondary.coverImage;
        }
        byId.set(incoming.id, {
          ...secondary,
          ...primary,
          coverImage: resolvedCover,
          videoUrl: primary.videoUrl || (exTs === inTs ? secondary.videoUrl : undefined),
        });
      };

      if (bundleSnap && bundleSnap.exists()) {
        const bData = bundleSnap.data();
        if (Array.isArray(bData?.removedIds)) {
          for (const rId of bData.removedIds) {
            if (rId) removedSet.add(String(rId));
          }
        }
        if (Array.isArray(bData?.campaigns)) {
          for (const c of bData.campaigns) {
            mergeItem(c);
          }
        }
      }

      if (snap) {
        snap.forEach((d) => {
          mergeItem(d.data());
        });
      }

      return Array.from(byId.values());
    } catch (err) {
      console.warn('[Firestore] Fetch campaigns error:', err);
      return [];
    }
  }

  public async deleteCampaignFromFirestore(
    tenantId: string,
    campaignId: string,
    remainingCampaigns?: DonationCampaign[],
    deletedCampaignIds?: string[]
  ): Promise<boolean> {
    const uid = this.getTenantWritableUid();
    if (!uid) return false;
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const docId = `${cleanTenant}_${campaignId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const tasks: Promise<any>[] = [deleteDoc(doc(db, 'campaigns', docId))];
      if (cleanTenant === 'tenant_nour') {
        const portalDocId = `portal_${campaignId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
        if (portalDocId !== docId) {
          tasks.push(deleteDoc(doc(db, 'campaigns', portalDocId)).catch(() => {}));
        }
      }
      if (Array.isArray(remainingCampaigns) || Array.isArray(deletedCampaignIds)) {
        const nowIso = new Date().toISOString();
        const uniqueDeleted = Array.from(new Set([...(deletedCampaignIds || []), campaignId].filter(Boolean)));
        tasks.push(
          setDoc(
            doc(db, 'settings', `${cleanTenant}_campaigns_bundle`),
            {
              tenantId: cleanTenant,
              ...(Array.isArray(remainingCampaigns)
                ? { campaigns: remainingCampaigns.filter((c) => c && c.id && !uniqueDeleted.includes(c.id)) }
                : {}),
              removedIds: uniqueDeleted,
              lastUpdated: nowIso,
              _updatedAt: nowIso,
              ownerUid: uid,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {})
        );
      }
      await Promise.all(tasks);
      return true;
    } catch (err) {
      console.warn('[Firestore] Delete campaign notice:', err);
      return false;
    }
  }

  public async syncCampaignContributionsToFirestore(
    tenantId: string,
    contributions: CampaignContribution[]
  ): Promise<boolean> {
    return this.syncTenantCollectionWithDeletions('campaign_contributions', tenantId, contributions);
  }

  public async fetchCampaignContributionsFromFirestore(tenantId: string): Promise<CampaignContribution[]> {
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'campaign_contributions');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const list: CampaignContribution[] = [];
      snap.forEach((d) => {
        const data = d.data() as CampaignContribution;
        if (data && data.id) {
          list.push(data);
        }
      });
      list.sort(
        (a, b) =>
          new Date(b.createdAt || b.date || 0).getTime() -
          new Date(a.createdAt || a.date || 0).getTime()
      );
      return list;
    } catch (err) {
      console.warn('[Firestore] Fetch campaign_contributions error:', err);
      return [];
    }
  }

  public async syncContributionsToFirestore(tenantId: string, contributions: MemberContribution[]): Promise<boolean> {
    return this.syncTenantCollectionWithDeletions('contributions', tenantId, contributions);
  }

  public async saveSingleContributionToFirestore(
    tenantId: string,
    contribution: MemberContribution
  ): Promise<boolean> {
    const uid = this.getTenantWritableUid();
    if (!uid) return false;
    try {
      if (!contribution || !contribution.id) return false;
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const nowIso = contribution.updatedAt || contribution._updatedAt || new Date().toISOString();
      const docId = `${cleanTenant}_${contribution.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const docRef = doc(db, 'contributions', docId);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const cleanContrib = JSON.parse(JSON.stringify(this.stripSecretsDeep(contribution)));
      delete cleanContrib.createdAt;
      delete cleanContrib.updatedAt;
      await setDoc(docRef, {
        ...cleanContrib,
        id: String(contribution.id),
        tenantId: cleanTenant,
        associationId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        amount: Math.max(0, Number(cleanContrib.amount) || 0),
        status: cleanContrib.status || 'completed',
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save single contribution error:', err);
      return false;
    }
  }

  public async saveSingleOperationToFirestore(
    tenantId: string,
    operation: FinancialOperation
  ): Promise<boolean> {
    const uid = this.getTenantWritableUid();
    if (!uid) return false;
    try {
      if (!operation || !operation.id) return false;
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const nowIso = (operation as any).updatedAt || (operation as any)._updatedAt || new Date().toISOString();
      const docId = `${cleanTenant}_${operation.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const docRef = doc(db, 'operations', docId);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const cleanOp = JSON.parse(JSON.stringify(this.stripSecretsDeep(operation)));
      delete cleanOp.createdAt;
      delete cleanOp.updatedAt;
      await setDoc(docRef, {
        ...cleanOp,
        id: String(operation.id),
        tenantId: cleanTenant,
        associationId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        type: cleanOp.type || 'income',
        amount: Math.max(0, Number(cleanOp.amount) || 0),
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save single operation error:', err);
      return false;
    }
  }

  public async fetchContributionsFromFirestore(tenantId: string): Promise<MemberContribution[]> {
    try {
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const col = collection(db, 'contributions');
      const q = query(col, where('tenantId', '==', cleanTenant));
      const snap = await getFreshQuerySnap(q);
      const list: MemberContribution[] = [];
      snap.forEach((d) => {
        const data = d.data() as MemberContribution;
        if (data && data.id) {
          list.push(data);
        }
      });
      return list;
    } catch (err) {
      console.warn('[Firestore] Fetch contributions error:', err);
      return [];
    }
  }

  public async saveMemberCardSettingsToFirestore(tenantId: string, cardSettings: any): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = (tenantId || 'tenant_nour').replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const docRef = doc(db, 'settings', `${cleanTenant}_member_card`);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const filtered = this.filterAllowedFields(cardSettings || {}, FirestoreSyncService.SETTING_KEYS);
      await setDoc(docRef, {
        ...filtered,
        id: `${cleanTenant}_member_card`,
        tenantId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        _updatedAt: new Date().toISOString(),
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save member card settings error:', err);
      return false;
    }
  }

  public async fetchMemberCardSettingsFromFirestore(tenantId: string): Promise<any | null> {
    try {
      const cleanTenant = tenantId || 'tenant_nour';
      const docRef = doc(db, 'settings', `${cleanTenant}_member_card`);
      const snap = await getFreshDocSnap(docRef);
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      console.warn('[Firestore] Fetch member card settings error:', err);
      return null;
    }
  }

  public async syncPollsToFirestore(tenantId: string, polls: Poll[]): Promise<boolean> {
    return this.syncTenantCollectionWithDeletions('polls', tenantId, polls);
  }

  // ==========================================
  // PORTAL & PLATFORM IDENTITY SYNC
  // ==========================================
  public async savePortalSettingsToFirestore(portalSettings: any): Promise<boolean> {
    if (!this.getVerifiedUid()) return false;
    try {
      const docRef = doc(db, 'portal_settings', 'main');
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const nowIso = new Date().toISOString();
      const filtered = this.filterAllowedFields(portalSettings || {}, FirestoreSyncService.PORTAL_SETTING_KEYS);
      await setDoc(docRef, {
        ...filtered,
        id: 'main',
        lastUpdated: filtered.lastUpdated || nowIso,
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save portal settings error:', err);
      return false;
    }
  }

  public async fetchPortalSettingsFromFirestore(): Promise<any | null> {
    try {
      const docRef = doc(db, 'portal_settings', 'main');
      const snap = await getFreshDocSnap(docRef);
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      console.warn('[Firestore] Fetch portal settings error:', err);
      return null;
    }
  }

  public async savePlatformIdentityToFirestore(identity: any): Promise<boolean> {
    if (!this.getVerifiedUid()) return false;
    try {
      const docRef = doc(db, 'platform_identity', 'main');
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      const nowIso = new Date().toISOString();
      const filtered = this.filterAllowedFields(identity || {}, FirestoreSyncService.PLATFORM_IDENTITY_KEYS);
      await setDoc(docRef, {
        ...filtered,
        id: 'main',
        platformName: String(filtered.platformName || existingData?.platformName || 'SYOMAX').slice(0, 200),
        _updatedAt: nowIso,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (err) {
      console.warn('[Firestore] Save platform identity error:', err);
      return false;
    }
  }

  public async fetchPlatformIdentityFromFirestore(): Promise<any | null> {
    try {
      const docRef = doc(db, 'platform_identity', 'main');
      const snap = await getFreshDocSnap(docRef);
      return snap.exists() ? snap.data() : null;
    } catch (err) {
      console.warn('[Firestore] Fetch platform identity error:', err);
      return null;
    }
  }

  public async saveRegistrationFieldsToFirestore(
    tenantId: string,
    fields: any[],
    isGlobal: boolean = false
  ): Promise<boolean> {
    const uid = this.getVerifiedUid();
    if (!uid) return false;
    try {
      const cleanTenant = (!tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId).replace(/[^a-zA-Z0-9_\-]/g, '') || 'tenant_nour';
      const sanitizedFields = JSON.parse(JSON.stringify(Array.isArray(fields) ? fields : []));
      const updatedAt = new Date().toISOString();
      const docRef = doc(db, 'settings', `${cleanTenant}_registration_fields`);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingData = existingSnap?.exists() ? existingSnap.data() : null;
      await setDoc(docRef, {
        id: `${cleanTenant}_registration_fields`,
        tenantId: cleanTenant,
        ownerUid: existingData?.ownerUid || uid,
        registrationFields: sanitizedFields,
        _updatedAt: updatedAt,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (isGlobal) {
        const globalRef = doc(db, 'settings', 'global_registration_fields');
        const globalSnap = await getDoc(globalRef).catch(() => null);
        const globalData = globalSnap?.exists() ? globalSnap.data() : null;
        await setDoc(globalRef, {
          id: 'global_registration_fields',
          tenantId: 'global',
          ownerUid: globalData?.ownerUid || uid,
          registrationFields: sanitizedFields,
          _updatedAt: updatedAt,
          createdAt: globalData?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return true;
    } catch (err) {
      console.warn('[Firestore] Save registration fields error:', err);
      return false;
    }
  }

  public async fetchRegistrationFieldsFromFirestore(tenantId?: string): Promise<any[] | null> {
    try {
      if (tenantId === 'global') {
        const globalSnap = await getFreshDocSnap(doc(db, 'settings', 'global_registration_fields'));
        if (globalSnap.exists() && Array.isArray(globalSnap.data()?.registrationFields)) {
          return globalSnap.data().registrationFields;
        }
        return null;
      }
      const cleanTenant = !tenantId || tenantId === 'portal' ? 'tenant_nour' : tenantId;
      const docSnap = await getFreshDocSnap(doc(db, 'settings', `${cleanTenant}_registration_fields`));
      if (docSnap.exists() && Array.isArray(docSnap.data()?.registrationFields)) {
        return docSnap.data().registrationFields;
      }
      const globalSnap = await getFreshDocSnap(doc(db, 'settings', 'global_registration_fields'));
      if (globalSnap.exists() && Array.isArray(globalSnap.data()?.registrationFields)) {
        return globalSnap.data().registrationFields;
      }
      return null;
    } catch (err) {
      console.warn('[Firestore] Fetch registration fields error:', err);
      return null;
    }
  }

  // ==========================================
  // MEDIA UPLOAD WITH STORAGE & FIRESTORE LOG
  // ==========================================
  public async uploadMediaPermanently(
    fileOrBase64: File | Blob | string, 
    fileName: string, 
    category = 'images',
    tenantId?: string,
    onProgress?: (percent: number) => void
  ): Promise<string> {
    try {
      const cleanName = fileName.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const url = await uploadToFirebaseStorage(fileOrBase64, category, {
        tenantId,
        category,
        fileName: cleanName,
        onProgress: (pct) => onProgress?.(pct),
      });
      return url;
    } catch (storageErr) {
      console.warn('[Firebase Storage] Primary upload failed, will fallback to server disk API:', storageErr);
      throw storageErr;
    }
  }
}

export const firestoreSyncService = new FirestoreSyncService();
