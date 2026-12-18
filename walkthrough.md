# Security Summary

We completed a comprehensive security audit and hardening pass across the SYOMAX platform—covering Firebase Firestore rules, Firebase Storage rules, backend API handlers, authentication/session controls, frontend URL handling, and project dependencies—while preserving all existing user accounts, data, layouts, and workflows.

### Key Protections Added & Issues Resolved

- **Firebase Storage Access Hardening (`storage.rules`)**: Removed an authentication bypass where client-supplied upload metadata (`request.resource.metadata`) could be forged to satisfy tenant-admin or file-ownership checks. Tenant administration now relies strictly on verified Firebase Auth custom claims or Super Admin identity, existing file ownership inspects stored `resource.metadata` only, overwrites are blocked on create (`resource == null`), and dangerous extensions (`.svg`, `.html`, `.js`, `.xml`, `.php`, etc.) are blocked case-insensitively.
- **Firebase Firestore Rules Hardening (`firestore.rules` — Deployed)**: Restricted `sub_admins` reads to authorized tenant admins or the account owner (preventing unauthorized scraping of sub-admin records), locked non-admin `ui_elements` writes to the caller's own tenant document ID, tightened poll vote updates so option counts cannot be forged, prevented non-admin users from publishing public `media_files` or targeting `'portal'`, and added strict numeric upper bounds on financial collections. Verified with zero warnings/errors and deployed live.
- **Cross-Tenant Media & Video Ownership Isolation (`src/server/imageApiHandler.ts`, `src/server/videoApiHandler.ts`)**: Added persistent per-tenant ownership tracking for uploaded images and videos (including chunked video uploads). Association admins and sub-admins can no longer overwrite or delete another association's images, videos, thumbnails, or upload assets into the main platform `'portal'` scope.
- **Sub-Admin Privilege & Tenant Isolation (`src/server/subAdminsApiHandler.ts`, `src/server/tenantsApiHandler.ts`)**:
  - Fixed a cross-tenant Firestore sync leak where saving one association's sub-admins pushed all associations' sub-admins into that tenant's cloud collection.
  - Blocked cross-tenant sub-admin ID overwrites on `POST /api/subadmins` and prevented sub-admins from escalating their own permissions or modifying their own status via `POST /api/subadmins/sync`, `POST /api/subadmins`, or `PUT /api/subadmins/:id`.
  - Stripped password hashes and salts from sub-admin login responses, blocked non-platform tenant admins from modifying internal ownership/Firebase Auth fields via `PUT /api/tenants/:id`, and enforced an explicit status allowlist on `POST /api/tenants/:id/toggle-status`.
- **Payment Integrity & Ad Settings Hardening (`src/server/platformPaymentsApiHandler.ts`, `src/server/adCampaignsApiHandler.ts`)**: Prevented cross-tenant overwriting of existing payment records by ID, eliminated raw body field injection on diverted platform support submissions (forcing server-generated IDs and allowlisted fields), stripped secrets from ad campaign settings responses, validated numeric fee bounds, and switched settings persistence to atomic writes.
- **Network, Origin & Frontend URL Safety (`src/server/securityMiddleware.ts`, `src/server/domainsApiHandler.ts`, `src/components/DynamicUIElements.tsx`)**:
  - Replaced overly broad wildcard CORS allowances (`*.vercel.app`, `*.netlify.app`, `*.web.app`, `*.firebaseapp.com`, `*.google.com`, `*.googleusercontent.com`) and plaintext HTTP same-host allowance with exact trusted origins (`syomax.com`, `*.syomax.com`, this project's Firebase hosting domains, `aistudio.google.com`, `*.ai.studio`, HTTPS same-host, and verified custom domains).
  - Pinned verified public IP addresses in custom DNS lookup callbacks during TLS and HTTP domain verification probes to prevent DNS rebinding against internal or cloud metadata addresses.
  - Validated external link protocols (`https:`, `http:`, or safe relative `/`) and enforced `noopener,noreferrer` in `DynamicUIElements` to block `javascript:` links and reverse tabnabbing.
- **Dependency Update (`package.json`)**: Upgraded `vite` to `6.4.6` to resolve a critical remote code execution vulnerability in earlier Vite 6.4.x releases.

### Items Requiring Your Review or Approval

- **Deploy `storage.rules`**: Firestore rules have been deployed live, whereas `storage.rules` has been hardened in the repository and should be deployed via the Firebase Console or Firebase CLI (`firebase deploy --only storage`).
- **Review Security Rules**: Please review `firestore.rules` and `storage.rules` carefully before broad public launch to confirm they match every operational policy of your organization.
- **Production Environment Secrets**: Ensure strong, persistent values are set for `SESSION_SECRET` and `SYOMAX_VAULT_MASTER_KEY` in your production runtime environment.
- **Authenticated Receipt/Document Viewing**: Receipts and legal documents are currently rendered directly via `<img>` and `<a href>` URLs in several admin views; switching `GET /api/images/:filename` for those categories to require Bearer authentication would break those views unless the frontend is migrated to authenticated blob fetching first (requires your approval before changing).

---

## PoC Verification

All implemented protections were validated using automated end-to-end checks against the real backend handlers, security middleware, rules linter, and dependency audit—restoring all local files cleanly afterward so no user data was altered:

1. **Cross-Tenant Image Deletion & Portal Upload Isolation**: Verified that Tenant B's admin receives `403 Forbidden` when attempting to delete Tenant A's uploaded image (file remains intact on disk), Tenant A's admin receives `403 Forbidden` when attempting to upload to `'portal'`, and Tenant A's admin receives `200 OK` when deleting its own image.
2. **Cross-Tenant Video Deletion & Thumbnail Overwrite Isolation**: Verified that Tenant B's admin receives `403 Forbidden` when attempting to replace Tenant A's video thumbnail or delete Tenant A's video, while Tenant A's admin succeeds (`200 OK`) on its own video.
3. **Sub-Admin Cross-Tenant Hijack & Self-Escalation Prevention**: Verified that Tenant B receives `403 Forbidden` when submitting Tenant A's sub-admin ID on `POST /api/subadmins`, and that a sub-admin receives `403 Forbidden` when attempting to elevate its own permissions through `POST /api/subadmins/sync`.
4. **Credential Hash Stripping**: Verified that `stripSecretsDeep` removes `passwordHash`, `passwordSalt`, `plainPassword`, and nested `clientSecret` fields before responses leave the server.
5. **Payment ID Overwrite & Support Mass-Assignment Prevention**: Verified that Tenant B receives `403 Forbidden` when attempting to overwrite Tenant A's payment record ID, and that diverted `platform_support` submissions ignore attacker-supplied `id`, `status: "confirmed"`, `reviewedBy`, and arbitrary injected keys.
6. **CORS Origin Allowlist**: Verified that untrusted origins (`https://evil.vercel.app`, `https://phishing.web.app`, `https://attacker.firebaseapp.com`, `https://evil.netlify.app`, `https://untrusted.google.com`, `https://attacker.googleusercontent.com`, `http://syomax.com`, `null`) are rejected, while `https://syomax.com`, `https://www.syomax.com`, `https://gen-lang-client-0919287105.web.app`, `https://aistudio.google.com`, and HTTPS same-host origins are allowed.
7. **SSRF & Private IP Guard**: Verified that loopback (`127.0.0.1`, `::1`, `localhost`), RFC1918 (`10.0.0.1`), and cloud metadata (`169.254.169.254`) targets are blocked.
8. **Ad Campaign Settings Validation**: Verified that `GET /api/ad-campaigns/settings` strips secrets and `POST /api/ad-campaigns/settings` rejects negative fee values with `400 Bad Request`.
9. **Firebase Rules & Build Checks**: Verified `npx eslint firestore.rules` passes with zero errors/warnings, `firestore.rules` deployed successfully, `vite@6.4.6` resolved the critical Vite vulnerability, and the production TypeScript check and build succeed cleanly.
