# Firestore Security Specification (Phase 0 — Hybrid Signal + Netlify Cloud Relay)

## 1. Data Invariants
1. **Default-Deny Catch-All**: `match /{document=**} { allow read, write: if false; }` is the first rule block. Only explicitly declared documents are reachable.
2. **No Collection Scraping (`allow list: if false`)**: `allow list` is strictly disabled on every collection (`/sync_signals`, `/cloud_relay`, `/cloud_relay_workspaces`) so clients can only access explicitly known document IDs via `get`.
3. **Path Variable & Payload Key Hardening**:
   - `/sync_signals/{signalId}` is strictly limited to `signalId == 'global'` with exact key allowlists (`last_updated`, `updated_by`) and `last_updated == request.time`.
   - `/cloud_relay/{docId}` is strictly limited to `docId == 'platform'` with exact key allowlists (`masterSettings`, `schools`, `proPackages`, `proPaymentMethods`, `proRequests`, `supportMessages`, `updated_by`, `updated_at`), list bounds, first-element type validation, and `updated_at == request.time`.
   - `/cloud_relay_workspaces/{schoolId}` enforces `isValidId(schoolId)`, `incoming().schoolId == schoolId`, exact key allowlists (`schoolId`, `settings`, `admins`, `candidates`, `voters`, `auditLogs`, `updated_by`, `updated_at`), bounded array sizes, and `updated_at == request.time`.
4. **No Plaintext Credentials & Delete Protection**: `allow delete: if false` on all relay/signal collections; admin credentials stored in relay use SHA-256 salted hashes (`sha256$...`) rather than plaintext passwords.

## 2. "Dirty Dozen" Adversarial Payloads (Must All Be Rejected)
1. **Unmatched Collection Access**: Read or write `/users/u1` or `/elections/e1` -> denied by catch-all.
2. **List Scraping**: `list` query on `/sync_signals`, `/cloud_relay`, or `/cloud_relay_workspaces` -> denied (`allow list: if false`).
3. **Delete Attempt**: `delete` on `/sync_signals/global`, `/cloud_relay/platform`, or `/cloud_relay_workspaces/osis_main` -> denied (`allow delete: if false`).
4. **Wrong Singleton ID**: Write to `/sync_signals/other` or `/cloud_relay/other` -> denied.
5. **ID Poisoning**: Write to `/cloud_relay_workspaces/bad id with spaces` -> denied by `isValidId()`.
6. **Shadow / Ghost Field Injection**: Write to `/sync_signals/global`, `/cloud_relay/platform`, or `/cloud_relay_workspaces/osis_main` with extra undeclared keys -> denied by `.keys().hasOnly(...)`.
7. **Missing Required Field**: Omit `updated_at` or `schools` on `/cloud_relay/platform` -> denied by `.keys().hasAll(...)`.
8. **Temporal Spoofing**: Client-provided `last_updated` or `updated_at` != `request.time` -> denied.
9. **Empty or Oversized `updated_by`**: `updated_by: ""` or length > 128 -> denied.
10. **Mismatched Workspace `schoolId`**: Write `/cloud_relay_workspaces/osis_main` with `schoolId: 'other_school'` -> denied.
11. **Array Type Poisoning**: Write `schools: ["not_a_map"]` or `voters: [123]` -> denied by element map type check (`list[0] is map`).
12. **Unbounded Array Exhaustion**: Exceed list `.size()` limits (`schools.size() > 500`, `voters.size() > 5000`, etc.) -> denied.
