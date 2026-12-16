# Phase 10 Final Independent Audit — YouTube Integration and Publishing Readiness

Audit date: 2026-12-16

Scope: Phase 10 implementation on `main` at baseline commit `aafcaf5`
(`docs(phase10): record YouTube manager, schema and status`), including all prior Phase 10
commits: `430e163`, `d53912b`, `8ef26cb`, `6a616d8`, `66ed778`, `56d3f9c`, `aafcaf5`.

Method: independent review of source, Prisma schema/migrations, shared schemas, API and web UI,
deterministic mock Google server and E2E tests, plus new negative/concurrency/recovery tests.
The previous completion report was not treated as evidence; every claim below was re-verified
against code and runtime behavior. No real YouTube API request was made; no video was uploaded,
published, scheduled or modified; no real channel thumbnail was changed. No OAuth secret, token,
encryption key or `.env` content was read into or printed in this report. `apps/api/.env`,
`docs/06-installation.md` and untracked `docs/american-physics-arena/` were not modified. Phase 11
was not started.

Status values used: **PASS**, **FAIL**, **NOT VERIFIED**, **NOT APPLICABLE**.

## 1. Executive Summary — PASS

Phase 10 delivers Google OAuth (Authorization Code + PKCE S256), AES-256-GCM token encryption,
multi-channel account management, validated upload drafts, an explicit approval gate, a resumable
chunked upload runner with retries/cancellation, YouTube thumbnail upload, playlist insertion,
quota/error handling, realtime progress events and a `/youtube` manager UI. All critical acceptance
requirements — approval gate, token security and upload recovery — were independently exercised and
now hold with regression coverage.

The independent audit found 9 confirmed defects (3 high-impact recovery/security/correctness
defects, 5 medium/race/error-handling defects, 1 low realtime payload defect) plus test coverage
gaps. Each defect was fixed with the smallest safe change and covered by a regression test. Final
quality gates all pass with real exit codes: `format:check`, `lint`, `typecheck`, `build`, `test`
(42 files / 354 tests) and `test:e2e` (14 Playwright tests), including the Phase 9 thumbnail
determinism E2E workflow and the Phase 10 YouTube E2E workflow.

Remaining items are documented limitations, primarily the explicitly unsupported token-key rotation
(reconnect required), in-memory single-process OAuth state/runner design (restart turns active
uploads into explicit FAILED requiring fresh approval), and live Google verification against a real
test channel, which by instruction was not executed and is provided as a manual checklist (§18).

## 2. Git and Repository Verification — PASS

- Branch `main`; baseline `HEAD` = `origin/main` = `aafcaf5b1d0d6ca22254a84f65eb682d50cb9c89`.
  No rebase, reset, amend or history rewrite was performed.
- Phase 10 commit sequence verified:
  `430e163 fix(web): make thumbnail exports deterministic` (Phase 9 regression fix),
  `d53912b feat(shared): add YouTube upload schemas`,
  `8ef26cb feat(api): add YouTube OAuth and upload management`,
  `6a616d8 feat(web): add YouTube upload manager`,
  `66ed778 test(e2e): cover YouTube OAuth, approval gate and resumable uploads`,
  `56d3f9c chore(config): document YouTube environment variables`,
  `aafcaf5 docs(phase10): record YouTube manager, schema and status`.
- Secret hygiene: `git status` shows `apps/api/.env` ignored and never staged; no Phase 10 commit
  or audit diff adds `.env` or credential values. Token/secret grep across tracked changes is
  clean. Tests use a deterministic test-only key and the mock server; token values are redacted
  from `/mock/state` and assertions verify issued tokens and ciphertext markers never appear in
  API responses or API logs.
- Audit remediation files (only confirmed Phase 10 defects + regression tests + this report):
  - `apps/api/src/modules/youtube/youtube.service.ts`
  - `apps/api/src/modules/youtube/google-youtube.client.ts`
  - `apps/api/src/modules/realtime/realtime.gateway.ts`
  - `apps/web/src/features/youtube/youtube-manager-page.tsx`
  - `apps/api/test/lib/mock-google.ts`
  - `apps/api/test/youtube.api.test.ts`
  - `apps/api/test/youtube-client.test.ts` (new)
  - `apps/api/test/youtube-oauth-state.test.ts` (new)
  - `apps/api/test/realtime.gateway.test.ts` (new)
  - `apps/api/test/youtube.migration.test.ts` (new)
  - `docs/phase-10-audit.md` (this report)
- `docs/06-installation.md` is unchanged; `docs/american-physics-arena/` remains untracked and
  unstaged. The user's Vite dev server on port 5173 was not touched; E2E uses ports 4400/5273 with
  mock Google on 4410.

## 3. OAuth Security — PASS

Verified in `apps/api/src/modules/youtube/youtube.service.ts` and
`apps/api/src/modules/youtube/google-youtube.client.ts`:

- Authorization Code flow with PKCE S256: a random code verifier/challenge pair is generated per
  connect attempt and the verifier is stored with the single-use OAuth state entry.
- State is a random, single-use, 10-minute-TTL entry. It is consumed on success, on provider error
  (`access_denied`/`oauth_failed`), on exchange failure and on expiry. Callback distinguishes
  `invalid_state` (unknown/missing), `expired_state` (known but past TTL), `missing_code`,
  `oauth_exchange_failed`, `channel_not_found`, `google_unreachable`, `encryption_unavailable` and
  `oauth_failed`; it never logs authorization codes or tokens.
- Fixed during audit: previously pruning ran before lookup so expired states appeared as
  `invalid_state` and could never produce `expired_state`; denial callbacks did not consume state.
  Callback now looks up/deletes the state before pruning and deletes state in the error branch.
  Regression coverage: `youtube-oauth-state.test.ts` (fake timers: expired vs unknown, single-use)
  and API test "rejects replayed states, denied states and invalid authorization codes" (replayed
  success state → `invalid_state`, denial consumes state, invalid grant → `oauth_exchange_failed`,
  retry reuses state → `invalid_state`, bogus code → `oauth_exchange_failed`).
- Token refresh: proactive refresh when access token is near expiry, refresh-token rotation stored
  when Google returns a new refresh token, reactive refresh-and-retry-once on HTTP 401 during
  upload. Regression: API test "refreshes expiring tokens proactively, stores rotated refresh tokens
  and uploads small files" verifies one refresh request, encrypted token replacement and upload
  success.
- Revocation/reauth: revoked/expired/insufficient credentials map to `REAUTH_REQUIRED` (upload
  returned to editable `DRAFT` with `approvedAt = null` and clear message), history retained;
  reconnect reuses the channel account. Disconnect cancels active uploads, revokes the refresh (or
  access) token remotely when decryptable, clears stored tokens and marks account `REVOKED`.
  Regression: existing reauth/disconnect test verifies revoke request, token clearing and active
  upload cancellation.
- No token/ciphertext leaks: API tests assert issued access/refresh token strings and
  `accessTokenEnc`/`refreshTokenEnc` markers are absent from phase responses, upload responses and
  captured API server logs.
- Live Google OAuth verification against a real Google account is **NOT VERIFIED** in this audit
  by design (no real Google interaction allowed; manual checklist in §18).

## 4. Token Encryption at Rest (AES-256-GCM) — PASS

Verified in `apps/api/src/modules/youtube/token-crypto.ts` and `youtube-crypto.test.ts` (5 tests):

- Ciphertext format `v1:<ivB64>:<tagB64>:<ciphertextB64>` using AES-256-GCM with a fresh random
  12-byte IV per encryption, 16-byte authentication tag and fixed AAD
  `marble-studio:youtube-token:v1`.
- Key parsing accepts base64, base64url or hex representation of a 32-byte key from
  `TOKEN_ENCRYPTION_KEY`; invalid/missing keys fail with explicit configuration errors. Missing key
  blocks connect/approval with `encryption_unavailable`/503 rather than storing plaintext.
- Unit tests cover round-trip, randomized IV (different ciphertexts for same plaintext), tampered
  ciphertext/tag/IV rejection, wrong key rejection, malformed format rejection and key parsing
  formats.
- Accounts store only `accessTokenEnc`/`refreshTokenEnc`; API serializers never include ciphertext
  fields. Migration test seeds dummy encrypted values only in isolated temp DBs.
- Known documented limitation: **key rotation is not supported**. There is no multi-key keyring or
  re-encryption job; changing `TOKEN_ENCRYPTION_KEY` makes existing ciphertext undecryptable and
  surfaces an explicit `TokenCryptoError` requiring channel reconnection. This is recorded in §17.

## 5. Channel Account Management — PASS

Verified by code inspection, API tests and E2E:

- Multiple channels can be connected simultaneously (`channelId` unique; upsert preserves account
  id and reuses stored refresh token when Google omits it on reconnect). Account list exposes
  channel title/avatar/url, status (`CONNECTED`, `REAUTH_REQUIRED`, `REVOKED`), granted scopes and
  expiry, never token material.
- Draft uploads can target and switch accounts via `PATCH /api/uploads/:id` with `accountId`;
  non-existent account returns 404; revoked accounts reject draft creation/approval with clear
  conflict messages.
- Disconnect ordering fixed during audit: disconnect now cancels/aborts in-flight uploads and marks
  them `CANCELLED` with a clear message before waiting on remote revocation, so no bytes continue
  flowing to Google while disconnecting and the runner cannot race the revoked account. Existing
  test verifies active upload transitions to `CANCELLED`, revoke request sent, tokens cleared,
  history retained, reconnect returns the same account id.
- Regression: API test "supports multiple connected channels, channel switching on drafts and
  clears deleted thumbnails" connects two distinct channels, lists both, switches a draft from A to
  B, rejects a missing account with 404, deletes a selected thumbnail row and verifies FK `SET NULL`
  clears the draft association, then approves using channel B.

## 6. Upload Draft and Metadata Validation — PASS

Verified in `packages/shared-types/src/schemas/youtube.ts` (6 schema tests),
`apps/api/src/modules/youtube/youtube.service.ts`, and `apps/web/src/features/youtube/youtube-model.ts`
(8 web model tests):

- Strict create/update schemas reject unknown keys and status/ownership injection; at least one
  field required on update; no direct mutation of `status`, `approvedAt`, `progress`,
  `youtubeVideoId`, etc.
- Limits enforced: title 1–100 chars trimmed, description ≤5000 chars, tags ≤50 entries / ≤50 chars
  each / ≤500 total chars, category restricted to `YOUTUBE_CATEGORY_IDS`, playlist ID restricted to
  `[A-Za-z0-9_-]{1,64}`, privacy `private|unlisted|public`, `publishAt` ISO-8601 with timezone.
- Scheduling: `publishAt` must be in the future and privacy must be `private`; updated drafts are
  revalidated against final combined privacy/publishAt. API rejects scheduled non-private drafts and
  past timestamps.
- Draft creation/update validates account exists and is not `REVOKED`, video export exists, thumbnail
  (if selected) exists, belongs to the same project as the export's race, is already exported
  (`exportPath`, `exportFormat`, `exportChecksum`) and is ≤2 MB.
- Stale/missing thumbnail rejection fixed during audit: `ensureThumbnailRecord` now requires
  `exportChecksum`; approval calls `resolveThumbnailFile` which stats/reads the file, checks byte
  length, recomputes SHA-256 and rejects a mismatch with 400 before any state transition or upload.
  Runtime re-reads/re-hashes before calling `thumbnails.set` and fails the stage with an explicit
  checksum message if bytes changed. Orphan/missing export file approval returns 409; missing
  thumbnail export file returns 400.
- Edits are only allowed while status is `DRAFT`; active/published/failed/cancelled records reject
  edits with 409 (covered in existing API tests and approval-gate immutability assertions).

## 7. Approval Gate — PASS

The approval gate was treated as the highest-priority acceptance requirement and verified with
negative, restart and concurrency tests:

- Creating a draft performs no Google API call and leaves status `DRAFT` with `progress: 0`.
  Approval is the only path to `AWAITING_APPROVAL` and starts the runner; `progress: 0` is stored in
  the immutable audit trail.
- `POST /api/uploads/:id/approve` validates account `CONNECTED`, encryption key availability,
  video export existence/non-empty storage file, thumbnail ownership/exported/checksum match and
  schedule; then atomically claims the draft via `updateMany` where status is one of
  `DRAFT|FAILED|CANCELLED` and sets a monotonically increasing `approvedAt` stamp. Concurrent or
  stale approvals fail with 409.
- Runner startup re-checks `AWAITING_APPROVAL` + non-null `approvedAt`, then transitions to
  `UPLOADING` with `updateMany`; every progress persistence, finalization (`PUBLISHED`/`SCHEDULED`)
  and error transition filters on both active status and the exact `approvedAt` stamp. This fixes
  the race where a late runner from an earlier approval could overwrite a newer approval after
  cancel/re-approve.
- Published/scheduled records are immutable: further approve/cancel/PATCH return 409 and content
  remains unchanged (existing API test).
- Restart recovery fixed during audit: `onApplicationBootstrap()` reconciles any record left in
  `AWAITING_APPROVAL|UPLOADING|PROCESSING` into explicit `FAILED`, clears `approvedAt` and sets a
  message explaining the API restarted and approval is required again. No upload auto-resumes.
  Regression: API test stops the real API process while an upload is `UPLOADING`, restarts it with
  the same DB, verifies `FAILED` / `approvedAt: null` / `youtubeVideoId: null` / restart message and
  zero mock uploads, then re-approves and completes successfully.
- Concurrency/recovery regression: API test races two approvals (`[200, 409]`, single mock init and
  one upload), then runs an upload with delay, cancels it while `UPLOADING`, immediately re-approves,
  verifies PATCH on the new active run returns 409, and after the old delay elapses the published
  record retains the new title and only one video per approval is uploaded.

## 8. Resumable Upload Engine — PASS

Verified in `google-youtube.client.ts`, `youtube.service.ts`, mock Google server and tests:

- Session initiation `POST uploadType=resumable&part=snippet,status` sends title, description, tags
  (when non-empty), categoryId, playlist-free metadata and status `privacyStatus`,
  `selfDeclaredMadeForKids: false` and `publishAt` when scheduled; includes
  `X-Upload-Content-Length`/`Type`; accepts relative or absolute `Location` normalized against the
  upload base. Missing Location → explicit `GoogleNetworkError`; invalid URL → safe
  `GoogleNetworkError` (previously raw `TypeError`), and session start is wrapped in transient retry
  with cancellation support.
- Chunked uploads read the export from disk and send sequential chunks with
  `Content-Range: bytes <start>-<end>/<total>` using native `fetch` with timeouts and abort signal.
- `308` with `Range: bytes=0-N` advances to `N+1`. **Critical fix:** `308` without a `Range` header
  now falls back to the current request's `start` (zero bytes committed), not `end + 1`, preventing
  silent skipping of uncommitted bytes. Covered by unit tests (308 Range/no-Range, status query,
  relative Location, malformed 200, invalid/missing Location, 429 classification) and API test with
  mock `returnNoRangeOnce`.
- Ambiguous chunk failure performs a status query (`PUT` with `Content-Range: bytes */total`);
  empty/no Range returns offset 0, Range returns committed end+1; already committed bytes are not
  duplicated. Chunk retries use exponential backoff with configurable attempts/base delay, and
  non-retryable errors fail immediately. API retry test verifies dropped connection before and after
  store recovers with exact chunk count, monotonic non-overlapping offsets, status queries, two
  uploads with matching checksums and no duplicate bytes.
- Small file test: 1,024-byte video uploads as one chunk `start: 0, end: 1023, total: 1024` with
  correct checksum. Large multi-chunk tests (600–700 KB with 262,144-byte test chunk size) verify
  three ordered chunks and full checksum match.
- Session expiry: mock expires a session after a chunk; upload fails as `FAILED` with a clear
  session/not-found error, keeps `youtubeVideoId: null`, does not create a video, and re-approval
  starts a fresh session and completes. Mid-file 500s, 429 rate limits and both init failure modes
  retry and complete in API test "handles 308 without Range, rate limits, init retries, mid-file
  failures and expired sessions".
- Restart during upload is covered in §7 (marked FAILED, fresh approval required); resumable session
  URI is intentionally not persisted across failures/restarts (limitation §17).

## 9. Cancellation, Retries and Concurrency — PASS

- Cancellation aborts the active `AbortController`, transitions active records to `CANCELLED`,
  emits updates and ignores late runner results; cancel on a published/scheduled record returns 409;
  repeated cancel remains safe. Existing test verifies cancel during upload, stage-aware retry after
  failure, and quota failure semantics.
- Disconnect cancels active uploads first, then revokes/clears tokens (§5).
- Retry is stage-aware: if video upload already returned a video id, re-approval reuses it and
  re-runs only thumbnail/playlist/finalization without a new resumable session; if failure occurred
  before video completion, re-approval starts a new upload session. Tampered-thumbnail runtime test
  verifies failed upload keeps the video id, then recovery publishes the same video with unchanged
  mock upload/init counts and exact thumbnail bytes. Existing test verifies failure at quota/missing
  export/thumbnail stage and re-approval.
- Race safety: unique monotonic `approvedAt` stamp + `updateMany` predicates isolate concurrent
  approvals, cancel/re-approve races and stale runners; verified by concurrency regression test
  described in §7. In-process `activeControllers` map prevents duplicate controller overwrite for
  the same record in a single process.
- Failure error messages are sanitized: only `UploadStageError`, `GoogleApiError.safeMessage` and
  `GoogleNetworkError` messages are persisted; unexpected exceptions now store the generic
  "Upload failed due to an unexpected server error. Retry the upload." instead of raw internals.

## 10. Progress Events and UI — PASS

- `RealtimeGateway` on namespace `/events` emits `upload.updated` (snapshot with id, accountId,
  status, progress, youtubeVideoId, errorMessage) and `upload.progress`. Fixed during audit:
  `upload.progress` now includes `accountId` alongside id/status/progress so multi-account clients
  can attribute progress; web `UploadProgressEvent` updated accordingly. Gateway unit tests verify
  both events, payload fields, absence of credential terms and safe no-op when the Socket.IO server
  is not initialized.
- API emits updates on approval, progress milestones, stage transitions, completion, failure,
  cancellation and reauth; realtime emission is best-effort and cannot roll back committed DB state.
- `/youtube` manager UI (web model 8 tests, E2E `tests/e2e/youtube.spec.ts`) supports connecting
  channels, viewing multiple accounts/status, creating drafts from completed video exports,
  selecting thumbnails, editing metadata/schedule, approval gating (blocks unless draft ready and
  channel connected), progress display, cancel/retry, reauth notice and disconnect. E2E verifies
  PKCE connect, approval gate (draft upload does not call mock Google until approved), thumbnail set,
  reauth handling and disconnect end-to-end (14/14 tests passed, YouTube spec 18.2 s).

## 11. Custom Thumbnail Upload and Checksum — PASS

- Draft selection validates thumbnail ownership/project/exported state/2 MB limit. At approval and
  again immediately before upload, the export file is read, size-checked, SHA-256 recomputed and
  compared to stored `exportChecksum`; PNG/JPEG maps to `image/png`/`image/jpeg`.
- Upload sends exact bytes to `thumbnails.set`; mock records contentType, byte length and SHA-256,
  and API tests assert these match the fixture checksum. Playlist insertion receives the returned
  video id.
- Tamper fixes verified by regression test: modifying the thumbnail file before approval returns
  400 with checksum message, leaves draft intact, sends no init/upload; modifying it after approval
  during upload fails as `FAILED` with checksum message while retaining uploaded video id and zero
  thumbnails; restoring bytes and re-approving publishes the same video id, re-uploads only the
  thumbnail with original bytes/checksum and does not create a second video.
- Deleted thumbnail FK `SET NULL` clears draft selection and approval refuses stale selected rows;
  approval also refuses missing export files with 409. Existing test verifies thumbnail upload
  failure handling and successful thumbnail bytes/checksum.

## 12. Quota and Error Handling — PASS

- `google-errors.ts` parses Google JSON/OAuth error bodies into safe structured messages, maps
  categories (quota, rate_limit, auth, not_found, invalid, server, unknown) and marks only
  rate_limit/server as retryable. Quota reasons (`quotaExceeded`, `dailyLimitExceeded`,
  `uploadLimitExceeded`) produce explicit quota/daily-limit guidance and fail immediately without
  chunk retries; auth reasons (`invalid_grant`, `insufficientPermissions`, 401) map to reconnect /
  `REAUTH_REQUIRED`; rate limits (429 / rateLimit reasons) and 5xx/network errors retry with
  backoff; 404 yields clear not-found/session messages; unknown errors return generic safe text.
- Raw Google bodies, tokens, URLs with credentials and unexpected exception messages are not
  persisted or logged. API tests assert no tokens in responses/logs and verify quota exhaustion
  (`FAILED`, `progress: 0`, no mock init/upload), 429 retry, 500 chunk retry, session expiry and
  invalid session URL handling.

## 13. Phase 9 Thumbnail Determinism Regression — PASS

- Commit `430e163` contains the Phase 9 renderer determinism fix: `image.decode()` is awaited and
  canvases use `willReadFrequently: true` for deterministic PNG/JPEG exports. Phase 10 audit changes
  do not touch `thumbnail-renderer.ts`, `thumbnail-studio-page.tsx`, `thumbnail.ts` or Phase 9
  export storage paths.
- Full E2E suite passed: `tests/e2e/thumbnails.spec.ts` workflow 1 ("composes, exports and reloads a
  layered thumbnail identically", 32.0 s) verifies reload-identical checksums; workflow 2 passes
  (12.6 s). API thumbnail export test verifies exact 1280×720 bytes and checksum; migration upgrade
  test verifies existing Phase 9 thumbnail export metadata/checksum survive untouched. No Phase 9
  regression observed.

## 14. Database and Migration Audit — PASS

- Prisma schema includes `YouTubeAccount` (unique `channelId`, status, encrypted tokens, expiry,
  scopes, timestamps) and `YouTubeUpload` (account FK cascade, optional video export FK set null,
  optional thumbnail FK set null, metadata, status/progress, `approvedAt`, `uploadedAt`, error,
  indexes). Migration `20261215120000_phase10_youtube_uploads` adds `thumbnailId` with
  `ON DELETE SET NULL` and index `YouTubeUpload_thumbnailId_idx`.
- Fresh isolated database test (`youtube.migration.test.ts`): runs `prisma migrate deploy` on a temp
  DB and asserts all 6 migrations finished and none rolled back, expected tables exist,
  `YouTubeUpload.thumbnailId` column and index exist, and foreign keys are `Thumbnail.thumbnailId
  → SET NULL`, `VideoExport.videoExportId → SET NULL`, `YouTubeAccount.accountId → CASCADE`.
- Upgrade test: applies Phase 9 migrations to a temp DB, inserts existing Project, Thumbnail
  (with exportPath/format/bytes/checksum), YouTubeAccount and YouTubeUpload rows, applies the Phase
  10 migration SQL, and verifies all existing rows and thumbnail export metadata/checksum are
  preserved with `thumbnailId = null`. With `PRAGMA foreign_keys = ON`, deleting the thumbnail sets
  `thumbnailId` to NULL and deleting the account cascades-deletes the upload.
- E2E database preparation (`scripts/prepare-e2e-db.ts`) applied all 6 migrations to the isolated
  E2E DB successfully. Test temp DBs are created under OS temp dirs and cleaned up.

## 15. Test Commands, Counts and Actual Exit Codes — PASS

Focused audit runs (real `$?` from each command):

| Command | Exit code | Result |
| --- | --- | --- |
| `pnpm exec vitest run apps/api/test/youtube-client.test.ts apps/api/test/youtube-oauth-state.test.ts apps/api/test/realtime.gateway.test.ts apps/api/test/youtube.migration.test.ts` | 0 | 4 files, 11 tests passed |
| `pnpm exec vitest run apps/api/test/youtube-crypto.test.ts apps/api/test/youtube.api.test.ts` | 0 | 2 files, 18 tests passed (5 crypto + 13 API, including 7 new audit regressions) |

Final full quality gates after all fixes and formatting:

| Command | Exit code | Result |
| --- | --- | --- |
| `pnpm format:check` | 0 | `All matched files use Prettier code style!` (after formatting the 6 edited files; initial run caught style drift) |
| `pnpm lint` | 0 | ESLint clean |
| `pnpm typecheck` | 0 | All workspace packages, API and web typecheck |
| `pnpm build` | 0 | All packages, API and web production build succeed (only third-party Rollup zod comment warnings) |
| `pnpm test` | 0 | **42 test files passed, 354 tests passed** (137.9 s) |
| `pnpm test:e2e` | 0 | **14 Playwright tests passed** (3.2 m), including `thumbnails.spec.ts` and `youtube.spec.ts` |

Exit codes were captured directly from each command (`$?` immediately after), not from piped
tail output. New test coverage added during the audit: 18 tests total — 7 API regression tests,
5 resumable-client protocol tests, 2 OAuth state unit tests, 2 realtime gateway tests and 2
database migration tests.

## 16. Defects Found and Fixes Applied — PASS

1. **Critical — Active uploads stuck forever after API restart**
   - Reproduction: approve an upload, kill/restart the API while status is `AWAITING_APPROVAL`,
     `UPLOADING` or `PROCESSING`; no runner exists after restart, so the record stays active
     indefinitely and cannot be re-approved.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`,
     `apps/api/test/youtube.api.test.ts`.
   - Fix: implement `OnApplicationBootstrap` reconciliation that marks active records `FAILED`,
     clears `approvedAt`, stores an explicit restart message and logs recovered count; approval is
     required again before retry.
   - Regression: API restart test stops/restarts the real API process, asserts the FAILED state
     and then re-approves to successful publication.

2. **Critical — Resumable 308 without Range skipped uncommitted bytes**
   - Reproduction: mock Google returns `308` with no `Range` header for a chunk; fallback returned
     `end + 1`, advancing past bytes Google did not commit, silently corrupting/skipping content.
   - Files: `apps/api/src/modules/youtube/google-youtube.client.ts`,
     `apps/api/test/lib/mock-google.ts`, `apps/api/test/youtube-client.test.ts`,
     `apps/api/test/youtube.api.test.ts`.
   - Fix: fallback offset is the request `start`; added mock `returnNoRangeOnce` and explicit unit
     plus end-to-end regression assertions.
   - Regression: client test 308 with/without Range; API "handles 308 without Range, rate limits,
     init retries, mid-file failures and expired sessions" verifies exact ordered chunks and checksum.

3. **High — Thumbnail export checksum not verified at approval/runtime**
   - Reproduction: replace the exported thumbnail file after export/approval with different bytes of
     ≤2 MB and valid PNG/JPEG header; old code trusted record metadata/size and uploaded mismatched
     bytes to YouTube.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`,
     `apps/api/test/youtube.api.test.ts`.
   - Fix: `ensureThumbnailRecord` requires `exportChecksum`; `resolveThumbnailFile` reads bytes,
     verifies length and SHA-256 against stored checksum and returns checksum; approval verifies
     before claiming; runtime reads whole file, re-hashes and fails with explicit stage error if
     changed; file-read errors map to safe messages.
   - Regression: API "rejects tampered thumbnail exports at approval and runtime, then recovers
     without re-uploading video" covers 400 approval rejection, runtime FAILED then re-approval
     reuse of the already uploaded video with exact original thumbnail bytes/checksum.

4. **High — OAuth expired state unreachable and denial did not consume state**
   - Reproduction: generate state, wait beyond 10-minute TTL, complete callback; old pruning before
     lookup returned `invalid_state` instead of `expired_state`. Provider denial callback with
     `error=access_denied` left the state entry reusable.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`,
     `apps/api/test/youtube-oauth-state.test.ts`, `apps/api/test/youtube.api.test.ts`.
   - Fix: look up/delete state before pruning, enforce `pending.expiresAt <= Date.now()` as
     `expired_state`, delete state on provider error and prune afterward.
   - Regression: unit tests with fake timers distinguish expired from unknown and verify single use;
     API test verifies state replay, denial consumption/invalid code mapping without calling token
     exchange.

5. **High — Stale runner could overwrite a newer approval after cancel/re-approve**
   - Reproduction: slow upload, cancel while active, immediately re-approve; a late runner from the
     first approval could still update progress/finalize/fail the record because predicates checked
     only id + active status.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`,
     `apps/api/test/youtube.api.test.ts`.
   - Fix: assign a unique monotonically increasing `approvedAt` stamp on every approval; runner
     captures it and every persistence/finalization/error update filters on exact `approvedAt` plus
     status; emit/log only when a row was actually updated.
   - Regression: API concurrency test serializes concurrent approvals (`200`/`409`), cancels and
     re-approves with an old delayed runner, confirms active PATCH returns 409 and final title/upload
     counts belong only to the new approval.

6. **Medium — Disconnect revoked remote token before stopping active uploads**
   - Reproduction: disconnect while an upload is `UPLOADING`; remote revoke ran first, leaving a
     window where bytes continued flowing and the runner raced account revocation/state change.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`.
   - Fix: locate and abort active uploads, persist `CANCELLED` and emit snapshots before decrypting
     and revoking the token and clearing account fields.
   - Regression: existing reauth/disconnect test cancels an active upload on disconnect, verifies
     `CANCELLED` message, revoke request, token clearing and history retention.

7. **Medium — Raw unexpected error messages persisted to upload records**
   - Reproduction: trigger an unexpected non-Google/non-stage exception in the upload runner; old
     catch branch stored `error.message`, potentially exposing internals.
   - Files: `apps/api/src/modules/youtube/youtube.service.ts`.
   - Fix: unexpected errors now persist a generic safe message ("Upload failed due to an unexpected
     server error. Retry the upload."); only explicitly safe error classes retain detail.
   - Regression: upload failure tests assert safe sanitized messages and no token/secret leakage in
     responses or server logs.

8. **Medium — Invalid resumable session URL threw raw TypeError and session init lacked transient retry**
   - Reproduction: mock returns malformed `Location` header or transient 429/503 on session init;
     old `new URL` threw an unhandled TypeError and init failures failed without retry/abort support.
   - Files: `apps/api/src/modules/youtube/google-youtube.client.ts`,
     `apps/api/src/modules/youtube/youtube.service.ts`, `apps/api/test/lib/mock-google.ts`,
     `apps/api/test/youtube-client.test.ts`, `apps/api/test/youtube.api.test.ts`.
   - Fix: normalize Location inside try/catch, throwing safe `GoogleNetworkError` for invalid URL;
     pass `AbortSignal` into init request; wrap `createResumableUpload` in `withTransientRetry` so
     rate-limit/5xx/network failures retry with backoff and cancellation.
   - Regression: client tests for invalid/missing Location; API test configures `initFailureOnce`
     rate limit plus chunk failures and still completes the upload.

9. **Low — `upload.progress` Socket.IO event omitted accountId**
   - Reproduction: multiple connected channels, progress payload contained only id/status/progress;
     client could not attribute progress by account without a lookup.
   - Files: `apps/api/src/modules/realtime/realtime.gateway.ts`,
     `apps/web/src/features/youtube/youtube-manager-page.tsx`,
     `apps/api/test/realtime.gateway.test.ts`.
   - Fix: include `accountId` in `upload.progress` payload and web event interface; unit test
     asserts exact payload and absence of credential fields.

10. **Test coverage gaps closed during audit**
    - Added regression client tests (5), OAuth state tests (2), realtime gateway tests (2),
      migration fresh/upgrade tests (2), and 7 API integration regressions covering OAuth replay/
      denial/invalid code, proactive refresh/rotation and small file upload, 308 without Range/429/
      init retry/session expiry/re-approval, thumbnail tamper approval/runtime, concurrent approvals
      and stale runner, restart reconciliation, and multi-account switching/FK cleanup.

## 17. Remaining Limitations and Deferred Items — PASS

These are documented architectural limitations or deferred hardening items, not unmet Phase 10
requirements:

- **No token key rotation**: a single `TOKEN_ENCRYPTION_KEY` protects tokens with AES-256-GCM;
  changing the key makes stored ciphertext undecryptable and requires reconnecting channels. No
  multi-key ring, versioned key IDs or re-encryption migration exists (explicitly documented).
- **In-memory single-process coordination**: OAuth pending states/PKCE entries and active upload
  controllers live in the API process. Restarting between OAuth start and callback loses state
  (returns `invalid_state`); running multiple API instances is not supported for a shared upload
  queue. State TTL is enforced on callback.
- **In-process upload runner / restart semantics**: uploads are not durable jobs; restart
  reconciles active records to explicit `FAILED` requiring fresh approval rather than auto-resuming.
  A restart mid-video abandons the prior Google resumable session (session URI is not persisted),
  and a crash after Google creates a video but before persisting `youtubeVideoId` could leave an
  orphan remote video/draft with no automatic reconciliation against Google.
- **Failed upload metadata is not editable in place**: only `DRAFT` uploads can be edited; a stage
  failure caused by a wrong playlist ID or metadata (e.g. playlist not found) can be re-approved or
  replaced by a new draft, but correcting metadata requires creating a new draft (which uploads a
  new video) rather than editing the failed record.
- **Playlist ownership not pre-validated**: playlist ID syntax is validated but channel ownership
  and existence are verified only when Google rejects the insertion; failure retains the uploaded
  video id for retry after correcting server-side playlist access.
- **Quota is reactive**: no local quota accounting or preflight budget check; quota exhaustion is
  detected from Google's 403 response and surfaced as a non-retryable failure with reset guidance.
- **Live Google behavior is not verified in this audit**: all Phase 10 automated tests use the
  deterministic mock Google server; real Google API/SDK version behavior, real consent screens,
  actual quota limits and real channel thumbnail constraints remain to be validated with the manual
  checklist below.
- **Inherited local-first trust model**: like the rest of the Studio API, YouTube routes assume the
  local user and do not add user authentication/authorization; API and web stay origin-bound and
  token material is never returned.

## 18. Manual Real-Google Verification Plan — NOT VERIFIED

Not executed during this audit by instruction (no real uploads, publishing, scheduling, thumbnail
changes or token operations against Google). When explicitly authorized by a human, run on a
dedicated test channel and a disposable Google Cloud project; keep every upload **private** and do
not publish or schedule real content:

1. Create/use a Google Cloud project with YouTube Data API v3 enabled; configure an OAuth consent
   screen in testing mode with the dedicated test channel added as a test user; create an OAuth
   client of type Web application with redirect URI matching `GOOGLE_REDIRECT_URI`
   (`http://localhost:4000/api/youtube/oauth/callback` for local dev).
2. Generate a fresh 32-byte `TOKEN_ENCRYPTION_KEY` (base64) and set `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` and Google endpoint URLs in the local environment
   only; never commit or share values. Start API/web locally (mock Google disabled) and confirm
   startup logs show no secrets.
3. Connect the test channel: verify the consent screen requests the configured YouTube upload/
   channel scopes, PKCE is used in the authorization URL, callback succeeds, account shows
   `CONNECTED` with channel title/avatar, and the database stores only `v1:` ciphertext. Verify
   browser history/network responses/logs contain no access/refresh token.
4. Negative OAuth checks: cancel consent at Google → web shows access denied and state is consumed;
   wait past state TTL or alter state in callback → rejected as expired/invalid; reconnect same
   channel → account row reused, no duplicate account.
5. Prepare a short private test video export (a few seconds, small size) and a 1280×720 PNG/JPEG
   thumbnail under 2 MB; create a draft with `private` privacy, verify no Google upload call occurs
   before approval (draft stays `DRAFT`), then edit metadata/tags/schedule and verify validation.
6. Approve the draft with private privacy only: observe `AWAITING_APPROVAL → UPLOADING` with
   progress updates over Socket.IO/UI, verify exact chunk progress, completion to `PUBLISHED` with
   `youtubeUrl` opening the private video in YouTube Studio, thumbnail reflects the exported file,
   and description/tags/category match. Do not make the video public.
7. Optional private scheduled upload: create with `private` + future `publishAt`, approve, verify
   status becomes `SCHEDULED` and YouTube Studio shows the scheduled private video; do not wait for
   or force publication; delete it from YouTube Studio afterwards if appropriate.
8. Recovery checks on the test channel: simulate a transient network drop mid-upload (disable
   network briefly) and confirm resumable status query/retry completes with a valid video and no
   duplicate video; cancel an upload mid-transfer and confirm no published video remains in YouTube
   Studio; restart the API during an active upload and confirm the record is `FAILED` and requires
   fresh approval; revoke app access in Google account settings → upload/refresh transitions to
   `REAUTH_REQUIRED`, then reconnect and retry.
9. Quota/error checks: confirm a controlled invalid playlist ID fails at playlist stage with clear
   message and no corrupt video; if safe, observe quota response handling on the disposable project
   and confirm explicit quota message; verify no token appears in logs.
10. Disconnect: confirm remote token revoke succeeds (or logs a clear warning), active uploads are
    `CANCELLED`, tokens cleared, history retained; reconnect reuses the channel account.
11. Clean up: delete test videos from the test channel/Studio as appropriate, revoke test tokens,
    remove local test credentials, and record pass/fail evidence without storing secrets.

## 19. Phase 11 Status — NOT APPLICABLE

Phase 11 was not started. All audit work was limited to Phase 10 defects, the existing Phase 9
rendering determinism regression fix, regression tests and this audit report.

## 20. Final Acceptance Recommendation

Phase 10 meets the required OAuth security, token encryption, channel management, validation,
approval gate, resumable upload recovery, cancellation/retry/concurrency, thumbnail upload,
quota/error handling, realtime/UI and migration requirements. The critical acceptance requirements
(approval gate, token security, upload recovery) were independently tested including negative,
restart and concurrency scenarios. All confirmed defects were fixed with regression tests and all
six quality gates pass with real exit codes 0. The remaining items are documented architectural
limitations and live-Google verification that by instruction was not executed and is covered by
the manual checklist above.

**ACCEPTED WITH LIMITATIONS**

## 21. Phase 10.1 Hardening Addendum

Phase 10.1 production reliability hardening supersedes several limitations recorded earlier in this
audit (see `docs/phase-10.1-hardening.md`):

- Resumable upload session state (encrypted session URI, approval/account/export binding, confirmed
offset and last request range) is now persisted and reconciled with Google on API restart. Crashes
after Google accepts the final chunk recover the video id without uploading a second video; when
the remote state cannot be proven the upload enters `RECONCILIATION_REQUIRED` and requires explicit
manual confirmation after checking YouTube Studio.
- Token encryption now uses a versioned keyring and supports controlled, resumable token rotation
via `pnpm youtube:rotate-tokens [--dry-run]` (including `pnpm youtube:rotate-tokens -- --dry-run`),
with backward compatibility for legacy `v1` ciphertext.
- `FAILED` and `CANCELLED` uploads can be edited in safe terminal states. When a YouTube video
already exists, only thumbnail and playlist can change and the video id is preserved so retries
never create duplicate videos. Playlist application checks membership before inserting so crash
recovery never duplicates a playlist item.
- The independent final audit (`docs/phase-10.1-final-audit.md`) re-verified these claims and fixed
four confirmed defects with regression tests: rotation CLI handling of the pnpm `--` separator,
approval compare-and-swap bound to exact `(status, approvedAt)`, guarded token-refresh persistence
plus local-first disconnect revocation, and the playlist membership pre-check. The source render
export is immutable in update requests.
- The single-process, fresh-approval-after-restart architecture and the live-Google manual checklist
remain as documented limitations. Phase 11 was not started.

Re-verified quality gates after the final audit: format:check, lint, typecheck, build, test (43
files / 383 tests) and test:e2e (14 tests) all exited 0 with no skipped or failed tests.
