# Firestore Security Specification (Phase 0 — Multi-School Hardened)

## 1. Data Invariants
1. **Identity Integrity**: Personal organizer collections (`/users/{userId}`, `/users/{userId}/sheetLinks/{linkId}`), admin registry (`/admins/{uid}`), and Master Platform settings (`/masterSettings/{settingId}`) enforce verified Firebase Auth identity (`request.auth.token.email_verified == true`), with Master Admin privileges reserved exclusively for `isAdmin()` (bootstrapped `tamtowiy8@gmail.com` or `/admins/{uid}`).
2. **Multi-School Isolation & Master Verification Gate**:
   - School accounts reside at `/schools/{schoolId}` (`status` in `['pending', 'verified', 'rejected', 'suspended']`).
   - Any school may submit a registration with `status == 'pending'`, but ONLY `isAdmin()` (Master Admin) may transition a school to `'verified'`, `'rejected'`, or `'suspended'`, or delete `/schools/{schoolId}`.
   - Election workspaces `/elections/{electionId}` (plus `candidates`, `voters`, `auditLogs`) using `ownerId == 'osis_shared_workspace'` are strictly gated on `electionId == 'osis_main'` OR an existing verified `/schools/{electionId}` document (`status == 'verified'`). Pending/rejected/suspended schools are denied access to `/elections/{electionId}`.
3. **Master Gate Relational Sync**: Subcollection writes (`/sheetLinks`, `/staffAccounts`, `/candidates`, `/voters`, `/auditLogs`) MUST verify parent document existence via `exists()` and parent state/ownership via `get()`.
4. **Immutable Ownership & Timestamps**: `ownerId`, `uid`, `electionId`, `schoolId`, and `createdAt` cannot be modified after creation. `createdAt == request.time` on creation and `updatedAt == request.time` on update.
5. **No Self-Assigned Admin Roles**: Standard users creating `/users/{userId}` MUST set `role == 'operator'`. School staff accounts `/schools/{schoolId}/staffAccounts/{staffId}` only allow `role in ['SUPERADMIN', 'ADMIN']` (never `'MASTER_ADMIN'`) and store salted password hashes (`passwordHash`), never plaintext passwords.
6. **Terminal State Locking**: Once an `/elections/{electionId}` document reaches `status == 'closed'`, non-admin owners cannot mutate it unless `isAdmin()` overrides.
7. **Zero PII Leakage & Strict List Enforcement**: No blanket `isSignedIn()` reads or lists. All `allow list` rules enforce `isSharedWorkspaceOwner(existing().ownerId)`, `existing().status == 'verified'`, or `existing().ownerId == request.auth.uid || isAdmin()` without calling `get()`/`exists()` inside `allow list`.

## 2. "Dirty Dozen" Adversarial Payloads (Must All Be Rejected)
1. **Unauthenticated Write**: Create `/elections/e1` with `request.auth == null` when `/schools/e1` is not verified.
2. **Unverified Email Write**: Create `/users/u1` with `request.auth.uid == 'u1'` and `email_verified: false`.
3. **Self-Assigned Admin / Verified School Escalation**: Create `/users/u1` with `role: 'admin'`, or create `/schools/s1` with `status: 'verified'` without Master Admin auth.
4. **UID / Owner Spoofing**: Create `/elections/e1` as `u1` with `ownerId: 'victim_uid'`.
5. **Ghost / Shadow Field Injection**: Create `/users/u1/sheetLinks/s1` or `/schools/s1` with undeclared fields.
6. **ID Poisoning**: Create `/elections/invalid id with spaces` violating `isValidId()`.
7. **Resource Exhaustion (1MB String)**: Create `/elections/e1/candidates/c1` with `vision` length > 1000 chars.
8. **Type Poisoning on Update**: Update `/elections/e1` changing `totalDpt` to string `"many"` or negative `-5`.
9. **Temporal Spoofing**: Create `/elections/e1` or `/schools/s1` with client-forged `createdAt` != `request.time`.
10. **Immutable Field Tampering**: Update `/elections/e1/voters/v1` changing `ownerId` or `electionId`, or `/schools/s1/staffAccounts/a1` changing `schoolId`.
11. **Orphaned Subcollection Write**: Create `/elections/nonexistent/voters/v1` where parent `/elections/nonexistent` does not exist.
12. **Terminal State Bypass & Unverified List Scraping**: Non-admin attempting `list` on `/schools` with unverified statuses or updating `/elections/e1` when `status == 'closed'`.
