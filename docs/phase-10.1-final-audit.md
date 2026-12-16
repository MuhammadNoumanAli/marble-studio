# Phase 10.1 — Final Independent Hardening Audit

Date: 2026-12-16
Scope: independent verification of `docs/phase-10.1-hardening.md` and the Phase 10.1 addendum in
`docs/phase-10-audit.md` for the Marble Studio YouTube integration. Phase 11 was not started.

No real Google OAuth, upload, publishing, scheduling, thumbnail or channel request was made. No
secret, token, encryption key value or `apps/api/.env` content was read, printed, modified or
committed. All test runs used isolated temporary SQLite databases and deterministic test keys.
`docs/06-installation.md` and the untracked `docs/american-physics-arena/` directory were not
modified. The user's running Vite server on port 5173 was not touched (Playwright E2E uses ports
4400/5273/4410 and `storage/db/marble-e2e.db`).

## 1. Audit baseline and method

- Branch `main`; audit started from Phase 10.1 commit `9e20d37` (preceded by `7fb4362`, `6ef0502`,
  `e7f85a2`). This audit's fixes, regression tests and documentation updates are committed together
  as a focused follow-up on `main` after all gates passed.
- Inspected actual source rather than trusting the completion report: Prisma schema and migration
  `20261216090000_phase10_1_upload_recovery`, API service/controller/runner
  (`apps/api/src/modules/youtube/youtube.service.ts`), Google client
  (`google-youtube.client.ts`), keyring crypto (`token-crypto.ts`), rotation service and CLI
  (`token-rotation.ts`, `apps/api/scripts/rotate-youtube-tokens.ts`), shared schemas, `/youtube` web
  manager and its model tests, realtime gateway, deterministic mock Google server
  (`apps/api/test/lib/mock-google.ts`), API/migration/crypto/client/rotation/E2E tests.
- Reproduced crash, restart, concurrency and failure scenarios deterministically against the mock
  Google server using explicit response delays and failure/echo hooks, inspecting both the SQLite
  rows and the mock server's recorded requests/chunks/uploads/thumbnails/playlist items.
- Quality gates were run from the repository root with stdout/stderr redirected to a temporary file;
  the real process exit status was read directly (no pipe masking).

## 2. Feature verification results

| Area | Status | Evidence |
| --- | --- | --- |
| Resumable upload persistence (encrypted session URI, binding, confirmed offset, last request range) | **PASS** (mock server) | `youtube.service.ts` runner and `recoverInterruptedUpload`; six boundary regressions in `youtube.api.test.ts`; session rows inspected in SQLite during and after crashes. |
| Crash recovery at all six required boundaries | **PASS** (mock server) | See §3 for exact test names and observed byte ranges/checksums/upload counts. |
| Session URI confidentiality in DB, API responses, errors, logs and realtime events | **PASS** | `sessionUriEnc` is AES-256-GCM `v2:` ciphertext; `sanitizeUploadErrorMessage` redacts echoed session URLs; regressions for chunk-time and recovery-time echo errors; `realtime.gateway.test.ts` asserts no credential fields. |
| Expired/unverifiable session safe state and manual reconciliation | **PASS** (mock server) | Expired-session test discards session and retries fresh; ambiguous completion test enters `RECONCILIATION_REQUIRED`, blocks approve/edit/cancel, requires `{ confirmNoVideoCreated: true }`, is idempotent across restarts and refuses rows with a video id. |
| Token keyring (`v1` compatibility, `v2` key ids/AAD contexts, missing key failures) | **PASS** | `youtube-crypto.test.ts` (8 tests); upload-session context separation verified. |
| Token rotation (dry-run no writes, safe rotation, resume, CAS, no leaks, CLI via pnpm) | **PASS** | `youtube-rotation.test.ts` (6 tests including root CLI `-- --dry-run` and missing-key failure); `rotate-youtube-tokens.ts`; isolated temp DB. |
| Editing `FAILED`/`CANCELLED` uploads before/after video creation | **PASS** | Editing regression in `youtube.api.test.ts`; `updateUpload` exact-state CAS; locked metadata after video creation; thumbnail checksum revalidation; source render export immutable; web model tests and E2E manager workflow. |
| Playlist/thumbnail retry idempotency | **PASS** (mock server) | Playlist membership pre-check (`playlistContainsVideo`) + boundary-6 regression (single playlist item, `playlistListQueries >= 1`); boundary-5 regression re-applies thumbnail on the same video id. |
| Security and concurrency races | **PASS** (within single-process architecture) | Concurrent approvals, stale runner after cancel/re-approval, approve-vs-cancel export race, disconnect-vs-refresh race, rotation CAS race, session echo sanitization. |
| Migration and backward compatibility | **PASS** | Fresh 7-migration chain; Phase 9 upgrade preservation; Phase 10 database upgrade preserving rows and legacy `v1` ciphertext (`youtube.migration.test.ts`, 3 tests). |
| Regression of Phase 10 baseline and Phase 9 thumbnail determinism | **PASS** | Full `pnpm test` 43 files / 383 tests and `pnpm test:e2e` 14 tests, all green. |
| Live Google API behaviour (OAuth, upload, thumbnail, playlist insert/list, reconciliation) | **NOT VERIFIED** | Real Google calls were prohibited by instruction; covered by the manual checklist in `docs/phase-10-audit.md` §18 and noted in `docs/phase-10.1-hardening.md` §5. |

## 3. Crash-boundary reproduction evidence

All tests are in `apps/api/test/youtube.api.test.ts` under the Phase 10.1 describe block (15 tests
total, 28 in the file). Each test asserts exact uploaded chunk ranges, total uploaded bytes, export
checksum, resumable init/upload counts and final video id.

| Boundary | Deterministic reproduction | Test name | Observed result |
| --- | --- | --- | --- |
| 1. Crash before sending a chunk (session URI not yet persisted) | `initResponseDelayMs` holds the init response after Google records init; stop/restart API mid-init. | `recovers a crash before any upload bytes are sent and starts a fresh session only after re-approval` | Recovery `FAILED` progress 0 with all session fields cleared; 0 chunks, 0 uploads, 0 status queries; re-approval creates one new session whose chunks cover exact ranges `[0,262143]`, `[262144,524287]`, `[524288,599999]` with total 600000 bytes, matching checksum, 1 uploaded video. |
| 2. Crash after Google stored a chunk but before the response | `chunkResponseDelayMs` + `chunkResponseDelayAt: 0`; DB shows `confirmedOffset 0`, `lastRequestEnd 262143`, encrypted `v2:default:` session. | `resumes after a crash with an unacknowledged chunk without skipping or duplicating bytes` | Restart queries Google status (`statusQueries >= 1`) and records `confirmedOffset 262144`; resume uploads only from byte 262144; exact ranges `[0,262143]`, `[262144,524287]`, `[524288,599999]`, 600000 bytes, matching checksum, 1 init, 1 uploaded video. |
| 3. Crash after receiving 308 for chunk 1 before offset persistence | `chunkResponseDelayMs` + `chunkResponseDelayAt: 1`; DB had `confirmedOffset 262144`, `lastRequestEnd 524287`. | `resumes from Google's committed offset after a crash between 308 receipt and offset persistence` | Restart records `confirmedOffset 524288` from Google; resume sends only `[524288,599999]`; exact three ranges across attempts, 600000 bytes, matching checksum, 1 uploaded video. |
| 4. Crash after Google accepts final chunk before local video-id write | `completeResponseDelayMs` after mock stores the completed upload but before 200 is returned. | `recovers a video accepted by YouTube before local persistence across a crash without uploading twice` | Restart status query returns the video id; id persisted, `FAILED` awaiting fresh approval; re-approval finalizes without a second resumable init or upload. |
| 5. Crash during thumbnail upload | `thumbnailResponseDelayMs`; mock recorded thumbnail, DB still `PROCESSING` with video id and null thumbnail marker. | `recovers a crash during thumbnail upload without uploading the video again` | Restart keeps video id; re-approval skips video upload (1 init, 1 upload, exact chunk ranges/checksum) and re-applies the thumbnail to the same video id; final `PUBLISHED`, marker set, session cleared. |
| 6. Crash during playlist insertion | `playlistResponseDelayMs`; mock recorded playlist item, DB still `PROCESSING` with null `playlistAppliedId`. | `recovers a crash during playlist insertion without duplicating the playlist item` | Restart keeps video id and thumbnail marker; re-approval performs membership GET (`playlistListQueries >= 1`), skips insert, leaves exactly 1 playlist item, 1 video upload; final `PUBLISHED` with `playlistAppliedId` set. |

Related recovery and sanitization regressions in the same file:

- `resumes an incomplete resumable upload from YouTube's confirmed offset after a restart`
- `discards an expired resumable session found after restart and starts one fresh upload`
- `requires explicit reconciliation when a completed upload response was ambiguous and keeps recovery idempotent`
- `cancels after Google accepted the final chunk and re-queries instead of uploading a duplicate video`
- `sanitizes echoed resumable session URLs in upload errors, API responses and logs`
- `sanitizes resumable session URLs returned by recovery status queries`
- `does not resurrect a disconnected account when an in-flight token refresh completes`
- `does not revive an upload cancelled while approval is validating the export`
- `edits failed uploads safely before and after video creation without creating duplicate videos`

## 4. Confirmed defects found and fixed during this audit

| # | Defect | Root cause | Fix | Regression test(s) |
| --- | --- | --- | --- | --- |
| 1 | Documented root command `pnpm youtube:rotate-tokens -- --dry-run` exited 1 (`Unknown argument: --`). | pnpm forwarded the `--` separator to the CLI argument parser. | `parseArgs` in `apps/api/scripts/rotate-youtube-tokens.ts` ignores a standalone `--`. | `runs the root rotation CLI with --dry-run through pnpm without writing or leaking secrets`; `fails the rotation CLI safely when a historical key is missing and reports without secrets` (`youtube-rotation.test.ts`). |
| 2 | Approval could overwrite a concurrent cancellation. | `approveUpload` compare-and-swap matched any `DRAFT|FAILED|CANCELLED` status after asynchronous export validation instead of the exact state validated. | CAS now matches exact `status` and `approvedAt` observed during validation (`youtube.service.ts`). Concurrent cancel returns 409 to approval, row remains `CANCELLED`, no Google traffic. | `does not revive an upload cancelled while approval is validating the export` (`youtube.api.test.ts`). |
| 3 | In-flight token refresh could resurrect a disconnected account; disconnect left tokens/status active while awaiting remote revoke. | `ensureAccessToken` persisted refreshed tokens with an unconditional update; `disconnectAccount` awaited remote revoke before persisting local revocation. | Refreshed token write uses `updateMany` guarded by `status != REVOKED` and fails with `UploadStageError` when the account was disconnected; disconnect aborts active uploads and persists `REVOKED` with cleared tokens before remote revocation, logging a warning on revoke failure. | `does not resurrect a disconnected account when an in-flight token refresh completes` (`youtube.api.test.ts`). |
| 4 | Retry after a crash between playlist insert and marker persistence could insert the video into the playlist twice. | Runner blindly called `playlistItems.insert` whenever `playlistAppliedId` was missing. | Google client adds `playlistContainsVideo` (`playlistItems.list` GET); runner checks membership first and skips insert when the video is already in the playlist. Mock server supports GET listing. | `recovers a crash during playlist insertion without duplicating the playlist item` (`youtube.api.test.ts`); `checks playlist membership and rejects malformed list responses` (`youtube-client.test.ts`). |
| 5 | Documentation claimed the source render export could be edited when no video exists. | Overstated `updateUpload` capability; the update schema does not accept `videoExportId`. | Corrected `docs/phase-10.1-hardening.md`: source export is immutable; channel remains editable before video creation with ownership revalidation. No production behaviour changed. | Verified by schema/DTO inspection and editing regression. |
| 6 | Two migration tests could time out under full-suite load on the low-power target machine. | Default 30 s Vitest timeout was tight for migration subprocess work. | Added 90 s per-test timeouts in `youtube.migration.test.ts` (test hygiene only, no production change). | `youtube.migration.test.ts` passes in full run. |

No other claim in `docs/phase-10.1-hardening.md` was contradicted by source or tests. Key verified
invariants: pending session URI is encrypted with the `youtube-upload-session` context and persisted
before any chunk; every chunk write is preceded by `sessionLastRequestEnd` and followed by
`sessionConfirmedOffset` from Google's Range; progress derives from confirmed offsets; startup and
re-approval always query Google status before sending bytes; ambiguous or unprovable final state
stops at `RECONCILIATION_REQUIRED`; reconcile requires explicit `{ confirmNoVideoCreated: true }`
and refuses rows with a video id; stale runners are blocked by `status` + exact `approvedAt`
guards; edits preserve `youtubeVideoId`, lock post-video metadata and revalidate thumbnail/export
checksums.

## 5. Quality gates (real exit codes)

All commands were run from the repository root after the fixes and regression tests were in place.
The `format:check` gate was re-run after the final documentation edits.

| Gate | Command | Files / tests | Skipped | Failed | Duration | Real exit code |
| --- | --- | --- | --- | --- | --- | --- |
| Formatting | `pnpm format:check` | All matched files conform | — | — | — | 0 |
| Lint | `pnpm lint` | passed | — | — | — | 0 |
| Typecheck | `pnpm typecheck` | all packages/apps passed | — | — | — | 0 |
| Build | `pnpm build` | all packages/apps built | — | — | — | 0 |
| Unit/integration | `pnpm test` | 43 files / 383 tests passed | 0 | 0 | 277.98 s | 0 |
| Browser E2E | `pnpm test:e2e` | 14 Playwright tests passed | 0 | 0 | 3.6 min | 0 |

`pnpm test` includes the 28 API tests, 6 rotation tests, 3 migration tests, 7 client tests, 8 crypto
tests, 2 OAuth-state tests, realtime gateway tests, web YouTube model tests, Phase 9 thumbnail
determinism tests, shared thumbnail schema tests and all pre-existing package suites. `pnpm
test:e2e` passed all 14 workflows including `tests/e2e/youtube.spec.ts` (PKCE connect, approval
gate, thumbnail, reauth, disconnect) against the deterministic mock Google server.

## 6. Security, scope and Git hygiene

- No `.env` file was read, printed, modified or staged; no secrets, tokens, ciphertext or generated
  export artifacts were added to Git.
- No real Google API request was made; mock server only.
- `docs/06-installation.md` untouched; untracked `docs/american-physics-arena/` preserved and not
  staged; user Vite server on port 5173 untouched.
- Phase 11 was not started and no unrelated features were implemented. Changes are limited to
  Phase 10.1 fixes, regression tests, mock server support, rotation CLI, migration test timeouts
  and the Phase 10.1/10 audit documentation.

## 7. Remaining limitations

- The upload runner remains in-process and single-instance. Restart terminates in-flight HTTP work;
  recovery reconciles with Google and always requires fresh explicit approval before further bytes
  or stages. No queue or multi-instance coordination exists.
- When remote state cannot be proven after a final-chunk attempt (session expired/lost after final
  request, completion without video id, malformed/error response, unavailable decryption key), the
  upload stops at `RECONCILIATION_REQUIRED` and requires manual YouTube Studio inspection and
  explicit confirmation that no video exists. The app never deletes, hides or re-uploads blindly.
- Key rotation is an explicit operator command. All historical keys must remain configured until
  rotation reports zero failures; losing a historical key requires reconnecting affected accounts.
  Rotation is safe to interrupt (per-row CAS) but is not automatically resumed.
- After video creation only thumbnail and playlist can be changed; all other metadata requires a new
  upload draft. Video deletion/update on YouTube is out of scope.
- Live Google verification (including `playlistItems.list` membership queries) remains deferred to
  the manual checklist and has not been executed; mock server coverage is not a substitute for live
  API validation.

## 8. Final status

**ACCEPTED WITH LIMITATIONS**

All Phase 10.1 hardening claims were independently verified within the deterministic mock-server
environment, all confirmed defects were fixed with passing regression tests, all six required crash
boundaries were reproduced with exact byte/checksum/single-upload evidence, and all six quality
gates pass with real exit code 0. Limitations are the documented single-process restart semantics,
explicit manual reconciliation when remote state is unprovable, operator-driven key rotation,
post-video metadata immutability and deferred live Google verification.
