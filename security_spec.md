# Security Specification — Digital Cow Dung Bank

## 1. Data Invariants
1. **Unique ID Format & Path Consistency**: Every submission and tracking document ID must strictly match `^DCDB-[A-Z0-9]{6}$` and equal `incoming().uniqueId`.
2. **Initial State Lock**: Newly created submissions and tracking documents must start with `status == 'Registered'`, `verified == false`, and `smsStatus == 'Pending'`.
3. **PII Isolation**: `/submissions/{submissionId}` stores farmer PII (`fullName`, `email`, `phone`, `address`, `latitude`, `longitude`) and is readable ONLY by verified Admins or the authenticated `ownerUid`. Public live tracking uses `/tracking/{submissionId}` and `/phone_lookups/{phoneHash}`, which contain zero PII.
4. **Tiered Updates & Terminal Locking**:
   - Non-admin clients may only update SMS delivery telemetry (`smsStatus` in `['Sent', 'Failed']`, `smsMessageId`, `smsError`, `updatedAt`) and cannot mutate `status`, `verified`, `estimatedKg`, `ownerUid`, or PII fields.
   - Only verified Admins (`email_verified == true` and bootstrapped admin email or `/admins/{uid}`) may verify submissions, change pipeline `status`, or list all submissions/clusters.
   - Once `status == 'Bio-Slurry Ready'`, non-admin updates are blocked.
5. **Temporal Integrity & Immutability**: `createdAt` and `updatedAt` must equal `request.time`; `uniqueId`, `ownerUid`, and `createdAt` are immutable after creation.
6. **Bounded Strings & Numbers**: Every string enforces explicit `.size()` bounds and regex/enum constraints; `estimatedKg` must be `> 0` and `<= 100000`.

## 2. The "Dirty Dozen" Attack Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated PII Read**: Unauthenticated `get` or `list` on `/submissions` or `/submissions/DCDB-123456`.
2. **Cross-User PII Read**: Authenticated non-admin user attempting `get` on another user's `/submissions/DCDB-123456`.
3. **Unverified Email Admin Spoof**: User with `email: 'apoorvaa640@gmail.com'` and `email_verified: false` attempting admin `list` or `update`.
4. **Shadow Field Injection**: Creating `/submissions/DCDB-123456` with an extra ghost key `{ isAdmin: true }`.
5. **Pre-Verified Creation**: Creating `/submissions/DCDB-123456` with `verified: true` or `status: 'Bio-Slurry Ready'`.
6. **Identity Spoofing**: Signed-in user creating `/submissions/DCDB-123456` with `ownerUid` set to a different user's UID.
7. **Non-Admin Status Escalation**: Non-admin attempting to update `status` to `'Collected'` or `verified` to `true` on `/submissions/DCDB-123456` or `/tracking/DCDB-123456`.
8. **Type / Value Poisoning**: Updating `smsStatus` to `'Hacked'` or `estimatedKg` to `-500` or `"invalid"`.
9. **Resource Poisoning**: Creating a document at `/submissions/AAAA...` (1.5KB string) or injecting a `> 300` char `address`.
10. **Client Timestamp Forgery**: Creating a submission with `createdAt` set to a backdated client timestamp instead of `request.time`.
11. **Cluster Rollback Attack**: Non-admin attempting to decrement `totalKg` or alter `targetKg` on `/clusters/{clusterId}`.
12. **Blanket List Scraping**: Unauthenticated or non-admin client issuing `list` on `/tracking`, `/phone_lookups`, `/clusters`, or `/admins`.
