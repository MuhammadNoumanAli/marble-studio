# Phase 10.1 — Production Reliability Hardening

Date: 2026-12-16
Scope: Phase 10 YouTube integration only (NestJS API, Prisma/SQLite schema, shared schemas,
`/youtube` web manager and the deterministic mock Google test server). Phase 11 was not started.

No real Google OAuth, upload, publishing, scheduling or thumbnail request was made. No secret,
token, encryption key value or `apps/api/.env` content was read, printed, modified or committed.
`docs/06-installation.md` and the untracked `docs/american-physics-arena/` directory were not
modified. The single-process local-first architecture (in-memory OAuth state/PKCE and one API
process coordinating uploads) was preserved.

## 1. Summary of findings and changes

| Priority | Original limitation / root cause | Hardening implemented |
| --- | --- | --- |
| A — Prevent orphaned YouTube videos | The upload runner persisted `youtubeVideoId` only after reading Google's final response. A crash after Google accepted the final chunk but before that write left an active record with no video id. Recovery marked the row `FAILED`, and approving again created a second video. | Persist the resumable session URI (encrypted) and its binding before any chunk request. On startup, query Google's resumable session status first. If Google reports completion with a video id, persist that id and mark the upload retryable for remaining steps only; never start a new video when a remote id can be established. If the remote id cannot be established safely, set status `RECONCILIATION_REQUIRED`, block approve/edit/cancel, and require an explicit manual reconciliation confirmation (`POST /api/uploads/:id/reconcile`) that no video was kept before retrying. |
| B — Resumable upload recovery state | Session URLs and confirmed byte offsets were in-memory/not persisted; a restart lost them. Local progress could be mistaken for the offset Google committed. | Added `sessionUriEnc` (AES-256-GCM under the `youtube-upload-session` context and its own associated data), `sessionApprovedAt`, `sessionAccountId`, `sessionChecksum`, `sessionTotalBytes`, `sessionConfirmedOffset`, `sessionLastRequestEnd`, `thumbnailAppliedChecksum` and `playlistAppliedId`. The session is bound to the upload, account, approval run and export checksum/size. Restart always queries Google's status with `Content-Range: bytes */total` before sending bytes, resumes only from Google's reported offset, discards expired/not-found sessions for a fresh upload, and uses the unique `approvedAt` stamp so stale runners from an earlier approval cannot overwrite newer state. Session URLs are redacted from persisted error messages, API responses, logs and Socket.IO snapshots. |
| C — Encryption-key rotation | Ciphertext used a single unversioned key and a plaintext token could only be re-encrypted by reconnecting. Changing the key stranded stored tokens. | Versioned keyring (`TOKEN_ENCRYPTION_KEYS`, `TOKEN_ENCRYPTION_ACTIVE_KEY_ID`) with encrypted-key identifiers (`v2:<keyId>:<iv>:<tag>:<cipher>`), distinct AAD per key id and purpose context, legacy `v1` compatibility via `TOKEN_ENCRYPTION_KEY` mapped to key id `default`, and `pnpm youtube:rotate-tokens [--dry-run] [--batch-size=N]`. Rotation decrypts each token with its historical key, skips already-active and revoked/empty rows, compares-and-swaps on exact old ciphertexts (safe to interrupt and re-run), reports JSON statistics and exits 1 on failures. Missing or wrong historical keys produce safe, actionable errors and leave rows unchanged; no plaintext token is logged or returned. |
| D — Correct failed-upload metadata | Only `DRAFT` uploads were editable, so fixing metadata after a quota/processing failure was impossible without creating a new upload. Blindly re-uploading after a video existed could create duplicates. | `DRAFT`, `FAILED` and `CANCELLED` are editable only when no final upload request is unconfirmed. Before video creation, metadata edits reset to `DRAFT` with `approvedAt` cleared and all session/stage state cleared. After video creation, channel, title, description, tags, category, privacy and schedule are locked; only thumbnail and playlist are accepted, `youtubeVideoId` is preserved, and approval retries only uncached stages (thumbnail/playlist/finalization) against the existing video id. Thumbnail ownership, export presence and checksum are revalidated at approval and runtime; stale runners cannot overwrite edited metadata because every write is guarded by status and the `approvedAt` stamp. The web form disables locked fields with an explanation, offers editing for failed/cancelled rows, shows video-exists guidance and provides a manual reconciliation dialog requiring an explicit checkbox. |

## 2. Detailed behavior and security notes

### A/B — Resumable lifecycle and orphan prevention

- Approval claims the row from `DRAFT|FAILED|CANCELLED` with a fresh unique `approvedAt`, setting
  `status=AWAITING_APPROVAL`. Any older runner holding a different stamp becomes stale and its
  conditional writes affect zero rows.
- Before the resumable session is created, the runner verifies the source export checksum/size and
  records the approval binding (`sessionApprovedAt`, `sessionAccountId`, `sessionChecksum`,
  `sessionTotalBytes`). A crash at this point is recoverable as a clean retry because no bytes were
  sent.
- Immediately after Google returns the resumable session URI, the URI is encrypted with AES-256-GCM
  under the `youtube-upload-session` context and persisted with the binding **before** any chunk is
  sent. The session URL is treated as a bearer credential: it never reaches API responses, logs,
  Socket.IO events or persisted error text, and `sanitizeUploadErrorMessage` redacts both known
  session URIs and Google upload URLs.
- Before every chunk request the client persists `sessionLastRequestEnd` for the range being sent.
  Progress shown in the UI/DB is derived from Google-confirmed offsets (0–90% during upload), not
  from bytes handed to the HTTP client.
- On API startup, active rows are reconciled:
  - `AWAITING_APPROVAL` or `PROCESSING` or any row with a persisted `youtubeVideoId` becomes
    `FAILED` with the video id preserved (or reconciliation required if `PROCESSING` lacks a video
    id) and waits for fresh approval.
  - Uploading rows without session tracking (e.g. rows created by the pre-10.1 version) become
    `RECONCILIATION_REQUIRED` because a video may already exist remotely.
  - Uploading rows with a valid bound session query Google status. `200` with a video id recovers
    the id and becomes `FAILED` with the id preserved; a `308` range becomes `FAILED` with progress
    and confirmed offset reflecting Google's response while keeping the session for the next
    approval; `404/410/400` (session expired/lost) discards the session and becomes `FAILED` ready
    for a fresh upload; ambiguous completion (`200` without an id), unavailable keys, network/auth
    failures during a final-attempt recovery, malformed protocol responses or other unconfirmable
    final states become `RECONCILIATION_REQUIRED`.
- Re-approval after a recovered failure queries status again (never trusts local progress), resumes
  from the confirmed offset without re-sending committed bytes, and clears session state once the
  video id is known or the upload is complete.
- Cancelling clears the session only when no final-chunk request was in flight. If a final request
  might have reached Google, the session is retained so the next approval re-queries status instead
  of creating a duplicate.
- `POST /api/uploads/:id/reconcile` accepts only `{ confirmNoVideoCreated: true }` for rows in
  `RECONCILIATION_REQUIRED` with no video id. It resets the row to `FAILED` with a fresh approval
  requirement; it refuses rows that already have a video id and is idempotent-safe (a second
  reconcile returns 409 because the status changed). Reconciliation also refuses `PUBLISHED`,
  `SCHEDULED` and active rows.

### C — Keyring and rotation

- `TOKEN_ENCRYPTION_KEYS` accepts comma/newline-separated `keyId:base64` pairs or a JSON object of
  `keyId -> base64`. `TOKEN_ENCRYPTION_ACTIVE_KEY_ID` selects the key for new ciphertext. A single
  legacy `TOKEN_ENCRYPTION_KEY` maps to key id `default` and can decrypt `v1` ciphertext; when
  multiple keys are configured, an active key id is required and conflicts are rejected at startup.
- Key ids are validated (`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`). New ciphertext is
  `v2:<keyId>:<ivB64>:<tagB64>:<cipherB64>`; AAD binds the key id, purpose (`youtube-token` or
  `youtube-upload-session`) and keyring version, so a token ciphertext cannot be substituted for an
  upload-session ciphertext or vice versa.
- Missing, malformed or wrong historical keys never silently discard credentials: decryption fails
  with a safe message naming the missing key id, uploads/refreshes fail without wiping stored
  ciphertext, and the rotation report records failures while exiting 1.
- `pnpm --filter @marble-studio/api youtube:rotate-tokens --dry-run` (or root
  `pnpm youtube:rotate-tokens -- --dry-run`) reports scanned/eligible/already-active/would-rotate/
  skipped/failed counts without writing. A real run re-encrypts each eligible account row with a
  compare-and-swap on the exact old access/refresh ciphertexts, so an interrupted run leaves
  already-rotated rows on the new key and untouched rows on the old key; re-running is idempotent.
  Revoked and empty-token accounts are skipped.
- `ensureAccessToken` re-encrypts refreshed access tokens under the active key and preserves the
  existing refresh token ciphertext when Google does not return a new one. No token plaintext is
  logged.

### D — Editing failed/cancelled uploads

- `updateUpload` permits `DRAFT`, `FAILED` and `CANCELLED` only. Active, `PUBLISHED`, `SCHEDULED`
  and `RECONCILIATION_REQUIRED` rows return 409. If `sessionLastRequestEnd` shows an unconfirmed
  final chunk, editing is rejected with guidance to approve again so the API can check YouTube
  first.
- When no video exists, any editable field (including channel and source export) is allowed after
  the usual ownership/schedule/thumbnail validation. The row returns to `DRAFT`, clears
  `approvedAt`, progress and session/stage markers, and requires fresh approval.
- When `youtubeVideoId` is set, attempts to change channel, title, description, tags, category,
  privacy or schedule return 409 naming the locked fields; only thumbnail and playlist changes are
  accepted. Validation rechecks channel ownership, thumbnail/project ownership, export presence,
  and schedule consistency. Changing the thumbnail or playlist clears the corresponding applied
  marker (`thumbnailAppliedChecksum`/`playlistAppliedId`) and returns the row to `DRAFT` with
  `approvedAt` cleared and `youtubeVideoId` preserved.
- At approval and runtime, the thumbnail file checksum is validated against the stored export
  checksum; a tampered file fails before any YouTube call and preserves the existing video id, so
  restoring the file and re-approving finishes only the remaining stages without a second upload.
- The web manager allows editing `FAILED`/`CANCELLED` rows, disables and explains locked metadata
  fields when a video exists, and clears an open edit form when the row leaves an editable status.

## 3. Database migration and backward compatibility

Migration `apps/api/prisma/migrations/20261216090000_phase10_1_upload_recovery/migration.sql`
only adds nullable columns to `YouTubeUpload`:

- `sessionUriEnc`, `sessionApprovedAt`, `sessionAccountId`, `sessionChecksum`,
  `sessionTotalBytes`, `sessionConfirmedOffset`, `sessionLastRequestEnd`,
  `thumbnailAppliedChecksum`, `playlistAppliedId`.

Existing Phase 10 rows and legacy `v1` token ciphertexts remain valid and untouched. Null session
columns on active rows are treated as legacy/untracked and trigger manual reconciliation rather than
a blind re-upload. New uploads write encrypted session state under the keyring; old `v1` tokens
continue to decrypt through `TOKEN_ENCRYPTION_KEY` until rotated with the CLI.

## 4. Tests and actual results

All tests use the deterministic mock Google server; no real Google request was made.

New/updated regression coverage:

- `apps/api/test/youtube.api.test.ts` — six Phase 10.1 regressions: crash after Google accepted the
  final chunk before local id persistence (recovers id, no second upload); restart during an
  incomplete upload (resumes from Google-confirmed offset, encrypted session persisted, no
  committed bytes re-sent); expired session after restart (discarded, fresh upload succeeds);
  ambiguous completion requiring explicit reconciliation (idempotent across restarts, approve/edit/
  cancel blocked, reconcile confirmation required); cancel after the final chunk was accepted
  (re-queries and finishes without a duplicate); editing failed uploads before and after video
  creation (locked metadata, checksum revalidation, preserved video id, stage markers, no duplicate
  thumbnail/playlist/video, channel/playlist/thumbnail updates).
- `apps/api/test/youtube-rotation.test.ts` — multi-account rotation with legacy/v2/active/empty/
  revoked rows, dry-run reporting, interrupted rotation resume, missing historical key handling,
  compare-and-swap concurrency race, and no plaintext token leakage.
- `apps/api/test/youtube-crypto.test.ts` — keyring parsing/validation, active-key encryption,
  context separation between token and upload-session ciphertexts, legacy `v1` compatibility,
  missing/wrong keys and malformed ciphertext errors.
- `apps/api/test/youtube-client.test.ts` — malformed/out-of-bounds Range headers and completion
  responses without a video id raise `GoogleProtocolError`/`GoogleCompletionError`.
- `apps/api/test/youtube.migration.test.ts` — fresh migration chain (including the new columns),
  Phase 9 upgrade preservation and an existing Phase 10 database upgraded via
  `prisma migrate resolve`/`migrate deploy` with legacy rows and ciphertext preserved.
- `apps/web/src/features/youtube/youtube-model.test.ts` — reconciliation status labels/blocker,
  editable statuses, playlist validation and video-exists approval behavior.
- Existing Phase 9 determinism/thumbnail tests, all Phase 10 API/audit tests, OAuth state tests
  and Playwright E2E workflows remain green.

Quality gates run with real exit codes (all commands from the repository root):

| Gate | Result | Exit code |
| --- | --- | --- |
| `pnpm format:check` | passed | 0 |
| `pnpm lint` | passed | 0 |
| `pnpm typecheck` | passed | 0 |
| `pnpm build` | passed | 0 |
| `pnpm test` | 43 files, 371 tests passed | 0 |
| `pnpm test:e2e` | 14 Playwright tests passed (3.6m) | 0 |

Migration results: fresh database applied all 7 migrations including
`20261216090000_phase10_1_upload_recovery`; existing Phase 9 upgrade test passed; existing Phase 10
database upgrade preserved accounts, legacy `v1` ciphertext, active upload progress/status and
published video rows while adding the new nullable columns.

## 5. Remaining limitations

- The upload runner remains in-process and single-instance. A process restart still terminates
  in-flight HTTP work; recovery always reconciles with Google and requires a fresh explicit human
  approval before any further bytes or stages are attempted. There is no automatic background
  resume and no multi-instance coordination/queue.
- If Google accepts the final chunk and the API dies before persisting the video id, the id can be
  recovered after restart only when the encrypted session URI, binding data and decryption key are
  available and Google still reports the session status. If Google no longer recognizes the session,
  returns a completion without an id, returns malformed/error responses during the final-attempt
  check, or the key is unavailable, the app cannot prove whether a video exists and deliberately
  stops at `RECONCILIATION_REQUIRED`. Manual inspection of YouTube Studio is then required; the app
  does not delete, hide or re-upload the video.
- The protocol cannot distinguish a session that expired after a non-final attempt from a server
  bug; a non-final `404/410/400` status check discards the session and retries safely (Google
  cannot have created a video from partial bytes alone). A lost session after a final attempt is
  always treated as ambiguous and requires reconciliation.
- Key rotation is an explicit operator command, not automatic on startup. It requires configuring
  all historical keys in `TOKEN_ENCRYPTION_KEYS` and an active key id; if a historical key is lost
  entirely, affected accounts cannot be decrypted and must be reconnected after removing/replacing
  them. Rotation is per-row compare-and-swap, so an interruption is safe but may require re-running
  the command. The CLI reads the API environment (including `apps/api/.env` via dotenv) locally;
  operators must keep that file out of version control.
- Metadata that cannot be changed after video creation (channel, title, description, tags,
  category, privacy, schedule) requires creating a new upload draft. Video deletion/update on
  YouTube is intentionally out of scope.
- Live Google API verification against a real test channel (OAuth consent, private upload,
  thumbnail/playlist, reconciliation of a genuine interrupted upload) remains a manual checklist
  item because real Google calls were prohibited. The deterministic mock server exercises the
  protocol paths.

## 6. Manual steps still required

1. Apply the migration (`pnpm db:migrate`) before starting the updated API.
2. For key rotation: configure `TOKEN_ENCRYPTION_KEYS` with every existing historical key plus the
   new key, set `TOKEN_ENCRYPTION_ACTIVE_KEY_ID` to the new key id, restart the API, then run
   `pnpm youtube:rotate-tokens -- --dry-run` and, after reviewing the JSON report (no tokens are
   printed), run `pnpm youtube:rotate-tokens`. Keep old keys in the keyring until rotation reports
   zero failures and all accounts are `alreadyActive` on a follow-up run; only then remove old keys.
   Never commit key values.
3. After any production restart, check upload history for `Reconciliation required` rows. Open
   YouTube Studio for the channel, confirm whether a video was created, and only if none exists use
   the manual reconciliation dialog (or `POST /api/uploads/:id/reconcile` with
   `{ "confirmNoVideoCreated": true }`). If a video exists, do not retry that upload record.
4. Complete the live Google checklist from `docs/phase-10-audit.md` §18 on a disposable test
   channel when authorized, verifying that the browser/logs never contain tokens or resumable
   session URLs.

## 7. Status

Phase 10.1 hardening is complete within the requested scope. All required regression scenarios and
quality gates pass with real exit codes. **ACCEPTED WITH LIMITATIONS** (single-process restart
semantics, explicit manual reconciliation when remote state is unprovable, and live Google
verification deferred as instructed).
