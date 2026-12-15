# Marble Studio

Local-first marble racing simulation and YouTube production studio. Phase 1 delivered the
monorepo foundation, the SQLite database, a NestJS API with dashboard aggregates and project
CRUD, and a React dashboard shell. Phase 2 adds the fixed-step simulation loop, deterministic
Rapier physics, the Three.js viewport, GPU diagnostics and the first benchmark log. Phase 3 adds
the 250-country catalog, rasterized flag textures, the flag atlas and marble materials, and the
Race Designer roster persistence. Phase 4 adds the track builder: six environments, ten segment
types, the data-driven obstacle library, shared preview/physics geometry, and validated GLB
model import. Phase 5 adds the deterministic race engine: all five modes with real multi-round
and tournament execution, a trace-timeline countdown, sensor-driven elimination and finish
detection, persisted runs and heats, a checksummed MST1 trace replay and the Race Day results
screens. Phase 6 adds the camera system: seven rigs, an eased shot timeline with cut/smooth
transitions, 16:9 and 9:16 framing, a persisted per-race camera sequence and a live HUD preview
over the stored trace. Phase 7 adds the offline render pipeline: a single-job API queue with
retry and stale recovery, a Playwright render worker that captures 720p30 H.264 through
WebCodecs over a binary WebSocket, resumable ten-second segments, FFmpeg remux and validated
MP4 downloads, and a production page for queueing and monitoring renders. Phase 8 adds the
audio engine (event-driven cue timeline, licensed music beds, fades, ducking and loudness
normalization), WebAudio preview, intro/countdown/title/labels/leaderboard/winner/outro overlays
for 16:9 and 9:16, FFmpeg audio muxing with `-movflags +faststart` and full MP4 validation,
export records with checksums/downloads and a storage panel. Phase 9 adds the Thumbnail Studio:
a 1280×720 Canvas 2D layer editor with bundled OFL fonts, guides and snapping, undo/redo, zoom,
trace-still capture, autosaved drafts, versioned configs and checksummed PNG/JPEG exports. Phase 10
adds YouTube Manager: server-side Google OAuth 2.0 with PKCE/state and AES-256-GCM token
encryption, channel connect/reconnect/disconnect, upload drafts with metadata, playlist, privacy
and scheduling, an explicit approval gate, resumable chunked uploads with retries and progress
events, remote thumbnail setting and retained upload history.

The architecture package lives in [`docs/`](docs/). Scope comes from
[`docs/07-roadmap.md`](docs/07-roadmap.md); measured results live in
[`docs/benchmarks.md`](docs/benchmarks.md).

## Requirements

| Tool    | Version    | Notes                                                                                                                  |
| ------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Node.js | 22.12.0    | `.nvmrc`; `engines` allows `>=22.12.0 <25`                                                                             |
| pnpm    | 12.29.0    | `packageManager` pin; corepack bundled with Node is broken on this machine, install with `npm install -g pnpm@12.29.0` |
| FFmpeg  | 8.x        | `ffmpeg` on `PATH` or `FFMPEG_PATH`; `ffprobe` via `FFPROBE_PATH` or the bundled `ffprobe-static` fallback             |
| Git     | any recent |                                                                                                                        |

## First-time setup

```powershell
cd D:\wamp64\www\marble-studio
pnpm install
pnpm exec playwright install chromium

Copy-Item .env.example apps\api\.env
# edit apps\api\.env: DATABASE_URL, STORAGE_ROOT, FFMPEG_PATH,
# WORKER_API_TOKEN, TOKEN_ENCRYPTION_KEY; for YouTube add
# GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from Google Cloud Console
```

Generate secrets with Node:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

pnpm 12 blocks dependency build scripts until they are approved. The approved list lives in
`pnpm-workspace.yaml` under `allowBuilds` (`better-sqlite3`, `esbuild`, `prisma`,
`@prisma/engines`). If a fresh install reports `ERR_PNPM_IGNORED_BUILDS`, run
`pnpm approve-builds --all`.

Create and seed the database:

```powershell
pnpm db:migrate
pnpm db:seed
```

`db:seed` inserts the 13 built-in obstacle definitions only; it never fabricates projects or
metrics.

## Commands

| Command                 | Action                                                                         |
| ----------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`              | Build packages, then watch packages and serve web (5173) + API (4000)          |
| `pnpm build`            | Topological build of packages and apps                                         |
| `pnpm typecheck`        | `tsc --noEmit` in every workspace                                              |
| `pnpm lint`             | ESLint 9 flat config                                                           |
| `pnpm format:check`     | Prettier check                                                                 |
| `pnpm test`             | Package build, Prisma generate, API build, Vitest unit + API integration tests |
| `pnpm test:e2e`         | Rebuild the isolated E2E database, then run Playwright on ports 4400/5273      |
| `pnpm gen:countries`    | Regenerate the country catalog from `countries-list` + native flag aspects     |
| `pnpm gen:flags`        | Rasterize every catalog flag to `assets/flags/<code>.png` + `LICENSES.txt`     |
| `pnpm check:flags`      | Verify 250 flags at 512×288 with alpha; runs inside `pnpm test`                |
| `pnpm db:generate`      | Regenerate the Prisma client (ESM)                                             |
| `pnpm db:migrate`       | Apply committed migrations                                                     |
| `pnpm db:seed`          | Upsert built-in obstacle definitions                                           |
| `pnpm probe:ffmpeg`     | Report available H.264 encoders and ffprobe availability                       |
| `pnpm probe:webgl`      | Run the headless/headed WebGL diagnostic matrix and append docs/benchmarks.md  |
| `pnpm bench:sim`        | Benchmark 10/20/50/100 marbles at 720p30 and append docs/benchmarks.md         |
| `pnpm poc:segmentation` | Run the docs/08 §8.7.7 segment PoC and append docs/benchmarks.md               |
| `pnpm check:disk`       | Report free space against `RENDER_MIN_FREE_GB`                                 |

Ports: web 5173, API 4000 (`/api` prefix), render worker 4100 (Phase 7+). The E2E suite starts
its own API and web servers on 4400/5273 against `storage/db/marble-e2e.db`, so it can run
while `pnpm dev` is active and never touches the development database.

## Layout

```
apps/web            React 19 + Vite 7 SPA; /simulation, /flags and project-scoped designer, track builder, Race Day, replay, cameras, thumbnail studio and production; render.html capture runtime
apps/api            NestJS 12 (ESM) REST API + Socket.IO gateway + Prisma 7; render-job queue and token-guarded internal worker endpoints
apps/render-worker  Node 22 worker: claim loop, Playwright Chromium capture, segment resume, FFmpeg remux and MP4 validation
packages/shared-types    Zod schemas, enums, canonical JSON/hash, arena, countries, track geometry, camera timelines, thumbnail configs and GLB validation
packages/simulation-core Seeded sfc32 PRNG, fixed 1/60 s clock, snapshots, slerp interpolation, MST1 trace writer/reader and checksums
packages/race-engine    Heat state machine, series/tournament execution, events, templates and standings
packages/camera-system  Rig presets, eased shot timeline evaluation, anchor resolution and 16:9/9:16 framing (Three math only)
packages/physics-engine  Rapier 0.21 world, demo arena, deterministic marble bodies and track colliders
packages/three-engine    WebGL2 renderer, quality presets, instanced marbles, flag atlas, materials, track preview
packages/obstacle-library  Thirteen data-driven obstacle definitions, colliders, motion and metadata
packages/ui         Theme tokens and shadcn-style primitives
assets/flags        Generated 512×288 flag PNGs and LICENSES.txt (public-domain sources)
assets/fonts        Bundled OFL-1.1 thumbnail fonts (Bebas Neue, Archivo Black, Inter) with manifest and licenses
scripts             probes, benchmarks, segmentation PoC, disk check, country/flag generation and validation
tests/e2e           Playwright dashboard, simulation, flags, designer, track-builder, race-day, cameras, thumbnails, YouTube and WebGL tests
storage             Runtime data (database, traces, renders, exports); git-ignored
```

## Phase 10 status

**Implemented**

- `shared-types` defines strict YouTube schemas shared by the browser and the API: account
  statuses (`CONNECTED`, `REAUTH_REQUIRED`, `REVOKED`), upload statuses (`DRAFT`,
  `AWAITING_APPROVAL`, `UPLOADING`, `PROCESSING`, `PUBLISHED`, `SCHEDULED`, `FAILED`,
  `CANCELLED`), privacy values, metadata/tag/category/playlist/schedule validation, create/update
  and approve/cancel payloads, and token-free response shapes.
- The API `youtube` module implements server-side Google OAuth 2.0 authorization-code flow with
  PKCE S256, single-use 10-minute `state` and offline access with consent. Tokens are encrypted at
  rest with AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`, AAD-bound, 32-byte key from
  `TOKEN_ENCRYPTION_KEY`) and never returned by any endpoint. `GET /api/youtube/accounts`,
  `DELETE /api/youtube/accounts/:id` and the `/api/youtube/connect` → `/api/youtube/oauth/callback`
  redirect manage channels; disconnecting revokes at Google, clears stored tokens and keeps
  history. A 401 during upload triggers a forced refresh; a failed refresh (`invalid_grant`) marks
  the account `REAUTH_REQUIRED`, returns active uploads to `DRAFT` and retains history.
- Upload records store title, description, tags, category, playlist, privacy (default `private`),
  scheduled publish time, linked `VideoExport` and linked `Thumbnail`. Drafts are created,
  edited (`PATCH /api/uploads/:id`) and cancelled without touching Google. Approval is an explicit
  `POST /api/uploads/:id/approve` gate: only `DRAFT` records for a connected account can be
  approved, the transition to `AWAITING_APPROVAL`/`UPLOADING` happens only after confirmation, and
  unapproved uploads never reach `UPLOADING`. The native `fetch` Google client (no `googleapis`
  dependency, endpoint overrides for tests) performs resumable uploads: resumable session init,
  chunked `Content-Range` PUTs, 308 offset resume, status queries after network loss, exponential
  backoff on retryable failures, non-retryable quota 403 handling with a clear message, remote
  thumbnail upload, optional playlist insert and progress mapped 0–100. Progress and status are
  exposed through REST and Socket.IO (`upload.updated`, `upload.progress`).
- `/youtube` is the YouTube Manager: channel connect/reconnect/disconnect with status cards,
  upload draft composer (export and exported-thumbnail selection with preview, metadata, tags,
  category, playlist, privacy and schedule), draft editing, an approval dialog, live progress,
  history rows with status badges, errors and `youtu.be` links, and clear quota guidance
  (1,600 units/day ≈ 6 uploads).
- Configuration adds `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, optional
  Google endpoint overrides, `YOUTUBE_CHUNK_BYTES`, `YOUTUBE_RETRY_ATTEMPTS`,
  `YOUTUBE_RETRY_BASE_MS` and `YOUTUBE_REQUEST_TIMEOUT_MS`. A deterministic mock Google server
  (`apps/api/test/lib/mock-google.ts`, `scripts/mock-google-server.ts`) backs the API integration
  and Playwright tests on port 4410 with test-only credentials and endpoint overrides.

**Verified**

- Unit tests cover the shared YouTube schema (6 tests), AES-256-GCM token crypto round-trip,
  tamper/wrong-key rejection and format validation (5 tests) and the web upload model helpers
  (8 tests). API integration tests (6 tests) cover OAuth state/PKCE/offline parameters and token
  redaction, the approval gate, mock resumable upload with chunk offsets, thumbnail set, public
  metadata and playlist insert, reauth marking with history retained, and disconnect/revocation.
- Playwright `youtube.spec.ts` runs one end-to-end workflow against the real API, web UI and mock
  Google server: connect (verifying PKCE S256, single-use state, offline access and scopes at the
  mock), create a private draft and confirm no upload traffic occurs before approval, edit the
  draft, cancel the approval dialog, approve and verify exact metadata, chunk offsets covering the
  full file, thumbnail bytes/checksum and playlist insert; force a 401 plus `invalid_grant` to
  observe `REAUTH_REQUIRED`, restored draft and retained history; reconnect and approve the
  retained draft as a private upload; then disconnect, confirm token revocation and history
  retention, reject new uploads with 409 and assert no access/refresh token, client secret,
  encryption key or ciphertext appears in any API response or the DOM.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test` (38 files, 336
  tests) and `pnpm test:e2e` pass.

**Deferred to Phase 11**

- A live upload against a real Google Cloud project requires the user's own OAuth client
  credentials and channel consent; the automated suite verifies the same HTTP flow against the
  mock Google server. Phase 11 covers performance, backup/retention tooling and final docs.

## Phase 9 status

**Implemented**

- `shared-types` defines `ThumbnailConfigV1`, one strict Zod schema shared by the browser and
  the API: a fixed 1280×720 canvas, up to 80 uniquely identified layers across eight
  discriminated types (background, image, flag, marble, obstacle, text, shape, winner), glow and
  shadow effects, text styling, and up to 24 guides. Configs canonicalize to the same JSON and
  SHA-256 hash in both places. `createDefaultThumbnailConfig` produces an eight-layer starter
  composition. Three OFL-1.1 fonts (`Bebas Neue`, `Archivo Black`, `Inter`) are bundled under
  `assets/fonts/` with `manifest.json` and licenses and loaded through the FontFace API (awaiting
  `document.fonts.ready`, with explicit errors instead of a silent system-font fallback) before
  any rendering or export.
- The API persists versioned thumbnail records (`GET/POST /api/projects/:projectId/thumbnails`,
  `GET/PATCH/DELETE /api/thumbnails/:id`). Updates validate the config, compute the canonical
  hash and clear stale export metadata only when the hash changes. `POST
/api/thumbnails/:id/export` rejects a hash mismatch with 409, inspects the uploaded base64
  bytes by signature and header (PNG IHDR / JPEG SOF) for format match and exact 1280×720
  dimensions, stores `storage/thumbnails/<id>.<png|jpg>` and records format, bytes, checksum
  and timestamp. `GET /api/thumbnails/:id/file` streams the file with the stored checksum in
  `X-Thumbnail-Checksum` (CORS-exposed). `POST /api/projects/:projectId/thumbnails/assets`
  accepts validated PNG/JPEG backgrounds (upload or trace still) into `MediaAsset` rows served
  by `GET /api/media/:id`.
- `/projects/:projectId/thumbnails` is the Thumbnail Studio: a Canvas 2D editor that renders the
  shared config at 1280×720 on its own stage and overlay canvases. It supports adding all eight
  layer types, selection, visibility, locking, reordering, duplication and deletion, a full
  property inspector with text presets, pointer drag/resize, arrow-key nudging (1 px / 10 px
  with Shift), guides with snapping, guide visibility, 60-step undo/redo and 25–100% plus fit
  zoom. A trace-still panel reads a completed run's stored trace in the shared preview scene and
  adds a 1280×720 JPEG capture as an image layer.
- Drafts autosave to localStorage while the document is dirty, flush on navigation/unmount, and
  restore on return with an explicit discard action; a `beforeunload` warning protects document
  unloads. Saved configs reload with identical layers, guides, fonts and export history; PNG/JPEG
  export saves the config, renders the canvas, uploads the base64 image for validation and
  storage, and downloads the rendered image (byte-identical to the stored export), warning when
  a PNG exceeds 2 MB.

**Verified**

- Unit tests cover the shared thumbnail schema (13 tests: defaults, strict layer validation,
  limits, duplicate IDs, canonical hash, fonts manifest/licenses) and the editor model (14 tests:
  layer defaults, duplication, 80-layer and 24-guide caps, guide placement, snapping candidates,
  resize anchoring and history) plus the text-layout fit helper (6 tests: no-op fit, boundary
  height, iterative shrink, re-wrap and minimum size).
- API integration tests verify versioned CRUD, canonical hash equality, stale-hash export
  rejection, exact 1280×720 PNG/JPEG inspection (including rejection of wrong dimensions or
  mismatched bytes), stored-file download with checksum, deletion cleanup and background asset
  upload/serving.
- Playwright `thumbnails.spec.ts` runs two workflows. Workflow 1 builds an 11-layer composition
  with a preset text layer, flag, winner badge and guides, exercises undo/redo, reorder, lock,
  arrow nudges, drag/resize and zoom, saves it, and checks the stored config. It exports PNG
  (under the 2 MB budget) and JPEG, inspecting real PNG IHDR and JPEG SOF dimensions at exactly
  1280×720 and matching the SHA-256 checksum across the API record, response header, stored
  file and browser download. After reload it confirms loaded fonts, identical layer properties
  and an identical re-exported PNG checksum and byte count. Workflow 2 captures a real trace
  still (a 1280×720 JPEG asset added as a 560×315 image layer), verifies draft autosave, dismisses
  the `beforeunload` warning, restores the draft after SPA navigation (including edits still
  inside the autosave debounce), discards it cleanly, and verifies corrupt drafts are removed
  instead of restored.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test` (34 files, 311
  tests) and `pnpm test:e2e` pass.

**Deferred to Phase 10**

- YouTube OAuth, upload management and remote thumbnail setting. Phase 9 exports and stores
  thumbnails locally only.

## Phase 8 status

**Implemented**

- `@marble-studio/audio-engine` builds the cue timeline from race events and run timing:
  countdown/start/elimination/finish/winner cues, intro/race/outro music beds with fades,
  ducking under announcements, a click fixture for measurement, the manifest licensing gate and
  one FFmpeg `filter_complex` graph per export. `scripts/gen-audio.ts` synthesises CC0 procedural
  48 kHz stereo WAV assets under `assets/audio/` with `manifest.json` and `LICENSES.txt`; assets
  without a license record cannot be selected or exported. `pnpm verify:audio` runs the G8.3
  click-cue fixture.
- Shared schemas add per-job options (overlays, audio buses, track overrides, volumes, ducking,
  filename) with strict validation. The API persists them, exposes `GET /api/audio/assets` and
  asset files, rejects unknown/unlicensed/wrong-slot audio at enqueue, records `VideoExport`
  rows with bytes/checksum/duration, and serves `GET /api/exports` and
  `/api/render-jobs/:id/download` with the stored checksum as `ETag`.
- The render worker mixes the audio timeline once to a 48 kHz stereo WAV, muxes it with the
  captured video using `-movflags +faststart` (audio path: exactly two streams, AAC-LC 128 kb/s
  for Draft and 192 kb/s otherwise; muted path: exactly one video stream with `-an`), and
  validates every MP4: streams, codec/profile, geometry, FPS, frame count, duration, audio
  start/duration, top-level `moov` before `mdat`, a full decode and SHA-256. Encoder selection
  probes `h264_qsv → h264_mf → libx264` with a 30-frame functional test and logs the chosen
  encoder plus measured encode speed. Cancelled or failed jobs remove temp capture/audio/probe
  files and any incomplete export.
- `/render.html` composites the intro card and countdown, title, LIVE ORDER leaderboard, marble
  labels, elimination announcements, camera captions, winner celebration and final-results/outro
  overlays in both 16:9 and 9:16. The production page adds WebAudio preview from the same
  timeline the worker exports (`buildAudioTimeline → buildPreviewSchedule`), music/SFX buses with
  mute/solo, fade and duck automation, a cue table and a storage panel listing exports with
  download and checksum.
- Disk guard preflight requires `max(RENDER_MIN_FREE_GB, 1.5 × estimated peak including the
audio WAV)`; the periodic `RENDER_DISK_FLOOR_GB` check stops capture at the next segment
  boundary with `DISK_LOW`.

**Verified**

- Real 60-second FINAL landscape export (`1920×1080@60`, 3,600 frames, 60.002 s, 57,095,709
  bytes, SHA-256 `407fc6db04b89a55bc8780b84c0b6a05e0e8d1ec722e086f436ee6fea5bbe101`): H.264
  High/yuv420p, AAC-LC 48 kHz stereo start 0.000 s duration 60.000 s, exactly 2 streams,
  top-level boxes `ftyp → moov → free → mdat` (moov before mdat), clean full decode, checksum
  matches the stored export. Chosen encoder `h264_qsv` (30/30 test frames, 4.4 fps measured on
  that run); capture 160.51 s (22.4 output fps). The machine was under concurrent host load
  during some runs, so encode speeds are recorded as measured per job.
- Real 60-second SHORTS vertical export (`1080×1920@60`, 3,600 frames, 60.002 s, 53,710,810
  bytes, SHA-256 `0b59b2971ea6684a3e432173ab8342f1042a78f0543df9c3700302caee3631d2`): same
  stream/audio/faststart validation and clean full decode; `h264_qsv` probe 12.8 fps, capture
  168.00 s (21.4 output fps). Sampled frames confirm intro/countdown, title, LIVE, LIVE ORDER,
  labels, camera caption, FINAL RESULTS (`US - WINNER`) and `THANKS FOR WATCHING` in both
  orientations.
- Real 8-second DRAFT audio export (1,483,464 bytes, SHA-256 `6860d0cc…`) and 60-second DRAFT
  audio export (20,408,136 bytes, SHA-256 `c36ef54c…`) pass the same validation.
- Real 8-second muted DRAFT export (`music=false, sfx=false`, 1,341,236 bytes, SHA-256
  `001eff87…`) validates as exactly one video stream with no audio stream, `moov` before `mdat`,
  clean full decode and matching checksum.
- G8.3 click fixture: 12 cues, max offset 0.000 ms (limit 40 ms), duration delta +0.0107 s
  (limit 0.05 s). Preview cue schedule matches the shared timeline exactly and matches the
  worker's manifest for the 60-second Probe job (3 music beds, 6 cues, 2 duck windows); the
  preview schedule's click times decode at 0 ms offset in the exported fixture.
- Loudness measured on both 60-second exports: −14.6 LUFS integrated (target −14), LRA 5.0 LU,
  true peak −0.8 dBFS after AAC encoding (codec overshoot above the −1.5 dBTP `loudnorm`
  ceiling). Recorded as measured.
- Cancellation with audio enabled: a FINAL job cancelled at 36% capture reached `CANCELLED` in
  ~1.1 s, the render page closed 59 ms after the request, no export file, temp segments/audio/
  probe files or Chromium/FFmpeg processes remained; only the persistent job logs stayed.
- Disk guard with audio enabled: `pnpm check:disk` reports 19.69 GB free (≥ 8 GB); a DRAFT job
  with `RENDER_MIN_FREE_GB=0` passed preflight with audio included, then a forced
  `RENDER_DISK_FLOOR_GB=1000` tripped `DISK_LOW` at the first capture boundary, failing cleanly
  with temp files removed and no export. Unit tests cover the audio-inclusive peak estimate.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test` (31 files, 277
  tests) and `pnpm test:e2e` pass.

**Deferred to Phase 10+**

- YouTube OAuth and upload. Thumbnail Studio was delivered in Phase 9. The Probe race ended on
  `TIME_LIMIT` with no eliminations, so elimination announcements are covered by render overlay
  unit tests rather than this export.

## Phase 7 status

**Implemented**

- `RenderJob` is a persisted queue with one global active job. States are
  `QUEUED → PREPARING → RENDERING → MUXING → COMPLETED`, with `CANCELLING → CANCELLED` and
  `FAILED`; retries stop at `RENDER_MAX_ATTEMPTS`, a heartbeat older than 30 s requeues the job
  (or finalizes a stale cancel), and create/cancel/list/get subscribe to Socket.IO progress
  events. `POST /api/internal/jobs/*` (claim, heartbeat, status, log) is guarded by
  `WORKER_API_TOKEN` (`x-worker-token`); the claim response carries the content-derived
  `run.traceRunId`, never the mutable database row id.
- Trace access for rendering uses a single-use page token (query `?token=` or `x-render-token`):
  `/api/internal/jobs/:id/trace` and `/events` return `Accept-Ranges`, `ETag` (trace checksum),
  honour `If-Range`, answer `HEAD`, `206` for a single range and `416` for an unsatisfiable one,
  and reject multipart ranges. `/api/runs/:id/trace` gained the same Range/ETag/HEAD behaviour
  for local replay. Completed exports stream from `/api/render-jobs/:id/download` with
  `Content-Disposition` and the stored checksum as `ETag`.
- `apps/render-worker` claims jobs, heartbeats (learning about cancels), and verifies the `.mst`
  bundle plus event sidecar in constant memory against the footer and combined checksum before
  touching a browser. It probes H.264 through QSV → Media Foundation → libx264 with a real
  30-frame encode, launches Playwright Chromium with D3D11/GPU flags, and receives frames over a
  binary WebSocket with flow control and a per-frame byte cap. H.264 is the primary path; the
  JPEG/MPEG-TS path remains the fallback. Temp files are confined to the job directory and
  removed on every exit path, and the manifest, segments and export are written atomically.
- Capture is segmented into 10 s chunks, each starting with a forced IDR and accompanied by a
  `{firstFrame, frameCount, bytes, sha256, codecConfigHash, firstPts}` sidecar. A retry scans
  segments, verifies continuity and parameter-set identity, and resumes at the first missing
  frame; completed segments are never re-rendered. A memory monitor samples Node, Chromium and
  FFmpeg RSS and aborts with `RESOURCE_MEMORY` instead of exhausting the machine.
- `/render.html` validates the single-use token and the trace's content-derived `runId`, reads
  snapshots through record-aligned Range windows, mounts the shared scene, evaluates the saved
  `camera-system` timeline, composites the HUD, runs a 30-frame WebCodecs Annex-B self-test,
  streams frames, reports progress, and honours cancel/backpressure. `/projects/:projectId/production`
  queues DRAFT renders for a completed run, shows live stage/progress/logs over Socket.IO, lists
  history with cancel and download, and links to the exported MP4.
- `pnpm poc:segmentation` is the docs/08 §8.7.7 artifact; its measured results are recorded in
  [`docs/benchmarks.md`](docs/benchmarks.md).

**Verified**

- Real 8-second race: 240 frames, 8.000 s, 1280×720 H.264 High/yuv420p, `h264_qsv` probe
  30/30 frames, six-field `ffprobe` agreement, a clean full decode, and `moov` before `mdat`;
  the downloaded file's SHA-256 matches the stored export checksum, and a ranged request returns
  `206 Content-Range: bytes 0-99/…`.
- Real 60-second race: 1800 frames and 60.000 s (17,755,276 bytes) across six 300-frame
  segments. All six share one SPS/PPS hash (`a9f2f8a0…`), and the export decodes end to end
  with zero FFmpeg errors. Memory stayed flat across the capture: Node 133–140 MB, Chromium
  600–609 MB, page JS heap 7.5–8.1 MB.
- Cancel during capture: the job became `CANCELLED`, the render page closed, the segments
  directory was removed, and no capture Chromium or FFmpeg process remained.
- Worker crash mid-capture: the job stayed `RENDERING` until the 30 s heartbeat cut-off, was
  requeued as attempt 2, resumed from the completed segment at frame 300, and finished
  `COMPLETED`; the orphaned Playwright browser exited with its control pipe.
- The segmentation PoC encodes three 60-frame segments with three separate encoder instances
  and one control instance: every segment remuxes and decodes alone (60 frames, 2.000 s), the
  180-frame concatenation is 6.000 s with `moov` first, and concatenating segments 0+2 yields
  exactly 120 frames and 4.000 s. Separate-instance SPS/PPS are identical, so Annex-B resume is
  safe.
- `pnpm test` passes with 26 files and 232 tests, including new worker tests for claim-response
  normalisation and parameter-set hashing.

**Deferred to Phase 8+**

- Audio (music bed, cue mix, loudness), intro/outro/title composition, STANDARD/FINAL/SHORTS
  end-to-end validation, thumbnail studio and YouTube upload. Phase 7 exports are video-only
  DRAFT MP4s.

## Phase 6 status

**Implemented**

- `camera-system` is a pure package (Three math only) that ships seven rigs — stadium,
  top-down, follow, marble tracking, finish line, cinematic and free — with preset poses and
  labels, and a six-shot default tour (stadium → top-down → follow → marble tracking → finish
  line → cinematic, 29 s total).
- Camera evaluation is a function of absolute seconds, not frame counters: shots clamp at the
  sequence ends, play in order with per-shot easing (`linear`, `ease-in`, `ease-out`,
  `ease-in-out`, `smoothstep`), interpolate from→to yaw/pitch/distance/zoom/FOV/target offset,
  and `smooth` transitions blend from the previous shot's end pose over `transitionSec`.
- Poses anchor to the field, start gate, finish line, current leader or a specific marble.
  Projection/framing helpers use a shared perspective camera, so an anchor stays inside the
  frame in both 16:9 (1920×1080) and 9:16 (1080×1920); aspect only changes the projection.
- `CameraSequenceV1` is validated by one strict Zod schema in the browser and the API: 1–40
  shots with unique ids, duration 0.5–60 s, and a marble anchor requires a seed index. One
  sequence is stored per race (`CameraSequence`, canonical JSON plus SHA-256 config hash) via
  `GET/PUT/DELETE /api/races/:id/camera`; GET returns 404 until a sequence is saved.
- `/projects/:projectId/cameras` is the editor: race/run pickers, a live preview over the stored
  trace that uses the same evaluator the Phase 7 render runtime will consume, 16:9/9:16 switch,
  timeline blocks, shot add/remove/reorder, a full pose inspector, title/leaderboard/elimination
  overlay toggles, scrub/play and 0.25–2× slow motion. The leader/follow anchor tracks the
  highest active marble in the interpolated frame, matching the HUD leaderboard.

**Verified**

- Camera unit tests cover duration and clamping, easing monotonicity, deterministic repeated
  evaluation, anchor midpoint/interpolation/resolution and fallback, the smooth-transition
  boundary, all seven rigs producing finite frames, vertical framing of every default shot at
  sampled timestamps, projection behind the camera and track anchor derivation.
- API integration tests verify 404 before save, canonical JSON/hash equality, idempotent
  re-save, a changed hash after edit, deep-equality GET, 400 for invalid sequences, and DELETE
  followed by 404.
- The Playwright camera spec builds a real race and trace, opens the default six-shot tour,
  switches to vertical framing, edits shot 1, saves, checks the stored document and hash,
  reloads and confirms the same document renders again, then plays the preview.

**Deferred to Phase 7**

- Frame capture, encoding and composited overlays. The editor previews HUD elements as DOM
  overlays; the render worker will consume the same `camera-system` evaluator.

## Phase 5 status

**Implemented**

- `race-engine` consumes per-tick `RaceFrame` snapshots and owns progression, not physics:
  `LAST_STANDING`, `FINISH_LINE`, `MULTI_ROUND`, `SURVIVAL` and `TOURNAMENT` share one heat state
  machine, countdown/start/elimination/finish/winner/celebration events, and deterministic
  tie-breaks (deepest fall first, then seed index; finishes by arrival order; survivors by seed).
- Multi-round and tournament are executed, not just planned. `MULTI_ROUND` rounds run until one
  survivor remains (the champion) or the configured budget is exhausted, so a small field can
  finish early and a one-marble heat is never scheduled; each round keeps the top `ceil(n/2)`
  (the final executed round advances exactly one winner) and persists each heat. `TOURNAMENT`
  snake-splits into `tournamentHeatSize` heats (default 8), advances exactly one representative
  per heat (the last-eliminated marble if every marble in the heat fell, with no fabricated
  winner) and runs byes as real 1-marble heats. Participant identity and original `seedIndex`
  survive every round; heat seeds derive from `(seed, round, heat)` through BigInt; the
  supported series limit is 32.
- The countdown is a real gate in the simulation timeline: physics poses stay frozen for
  `countdownTicks`, `race.countdown`/`race.start` fire on the correct ticks, and the trace plus
  replay show the same countdown at 0 s and 3 s regardless of frame rate.
- The countdown, finish order and timeout rules are deterministic. Finishers rank by arrival;
  in a finish-line timeout the greatest progress wins, with `seedIndex` as the tie-break (not
  seed 0). A marble that finishes and falls on the same tick counts as finished.
- Physics stays at a fixed 60 Hz step. The runner writes an `MST1` bundle per
  [`docs/08-performance.md`](docs/08-performance.md) §8.5 (header, metadata, snapshots, SHA-256
  footer and a JSONL event sidecar with a combined `MST-TRACE\0` checksum). Format versions are
  explicit and unsupported versions, truncation, corruption, structural errors and participant
  mismatches are rejected before replay.
- `POST /api/races/:id/simulate` persists a `SimulationRun` plus one `SimulationHeat` per executed
  heat, with placements, `eliminatedTick` and `isWinner`. Runs are reused by canonical
  `configHash`; `{ force: true }` re-simulates and keeps the same checksum. A per-race mutex
  serializes concurrent simulations, and failed runs leave no partial trace or inconsistent rows.
  `Race.status` follows `DRAFT | READY | SIMULATING | COMPLETED | ARCHIVED`.
- Trace access: `GET /api/runs/:id/trace` (full `.mst`, `X-Trace-Checksum` header),
  `GET /api/runs/:id/events`, `GET /api/runs/:id/events/raw` and `GET /api/runs/:id/heats`. The
  browser fetches the `.mst` and raw event sidecar, verifies the footer and combined checksum
  against the stored `traceChecksum`, then enables replay.
- `/projects/:projectId/races` is Race Day: choose a saved track per race, simulate, then open the
  replay. The replay renders the persisted trace with instanced marbles, slerp interpolation,
  hidden marbles after elimination/finish (and non-participants between heats), play/pause/scrub/
  speed controls, per-heat countdown, a live leaderboard that matches final placement once a
  heat ends, the event feed, a series heat table, champion label, winner card and final
  standings.
- Elimination sensors and finish-line overlaps come from Rapier collision events; the engine
  ignores elimination input in `NONE` mode and honors `ZONE_ONLY`.
- A committed test proves an obstacle interaction changes the marble trajectory or the result;
  the Phase 4 GLB hardening (30 MB cap, range/alignment/stride checks, embedded-image
  enforcement, finite transforms and disposal on unmount) is carried forward.

**Verified**

- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` and `pnpm test:e2e` pass with
  real exit codes; exact counts are listed in the Phase 5 acceptance report.
- Unit suites cover heat ordering, duplicate prevention, finish detection, completion, duration
  clamp, timeout ordering, countdown gating (0 s and 3 s), series advancement, duplicate
  advancement, byes/odd groups, tie-breaks, bracket sizes, champion consistency, tournament
  all-fall advancement, live-board ordering, trace header/footer, checksum verification,
  truncated/corrupted traces, unsupported versions and participant/snapshot integrity. API
  integration covers finish-line and elimination-zone races, multi-round/tournament persistence,
  small multi-round convergence, run reuse/force, concurrent simulation, forced-failure cleanup
  with a READY restore and GLB rejection.
- The Playwright race-day spec exercises all three workflows (single race with 3 s countdown,
  10→5→3 multi-round, 5-participant tournament with byes and champion) and recomputes the trace
  footer and combined checksums in the browser.
- Same seed, roster, track and rules reproduce the standings and trace checksum byte for byte.

**Deferred to Phase 7**

- HTTP Range, ETag, HEAD and render-worker token authentication on the trace endpoints. Phase 5
  serves complete files from the unauthenticated local-development API after browser-side bundle
  verification; `docs/08-performance.md` §8.5.10 records this explicitly and keeps the Phase 7
  Range/token contract normative.

**Still unsupported**

- Video capture/rendering, audio, thumbnails and YouTube publishing (Phases 7–10), and series
  rosters above 32 participants.

## Phase 4 status

- `TrackConfigV1` (`version`, `environment`, `segments`, `obstacles`, `models`) is defined once in
  `shared-types` and validated by the same Zod schema in the browser and the API. Element ids are
  unique across segments, obstacles and models; the API additionally checks every obstacle key
  against the registry and returns a 400 with a `path` per offending instance.
- Six environments and ten segment types (straight, curve, spiral, funnel, slope, loop, bridge,
  start gate, finish line, elimination zone) are built by one pure `buildTrackSegment` function.
  The Rapier colliders and the Three.js preview consume the same geometry, so preview and
  physics cannot drift apart.
- `obstacle-library` ships 13 definitions with colliders, difficulty, inspector fields and
  kinematic motion. Physics and preview only read the registry: the tests add a custom
  definition without touching the simulation loop.
- Kinematic obstacle transforms are evaluated from simulation time (`elapsedSeconds`), never
  wall-clock time, and a Vitest assertion pins the hammer rotation to the expected quaternion at
  600 ticks.
- `/projects/:projectId/track` is the builder: environment and palette pickers, snapping, a
  position/yaw/parameter inspector, scene list, orbit/zoom/click-to-select preview, live motion,
  draw-call/triangle/FPS diagnostics and save/reload with a canonical `configHash`.
- GLB import uses one shared validator (magic, version, JSON/BIN chunks, `asset.version`,
  accessor bounds, triangle modes, 250k triangle cap, 120 m extent cap). Valid models upload as
  base64 JSON to `storage/media/<projectId>/` and are stored as `MediaAsset` rows with triangle
  metadata; invalid files never reach the disk. `GET /api/media/:id` streams the stored file.
- Coverage: 11 GLB validator tests, 5 track-physics tests (8 segments + 5 obstacles, determinism,
  simulation-time motion, unknown keys, custom registry definition), API integration tests for
  valid/unknown configs and GLB upload/download, and a Playwright builder spec that edits,
  rejects an invalid GLB, saves, reloads and verifies the database document.
- Not included yet: race rules/templates, obstacle presets beyond the library, video capture,
  thumbnails and YouTube.

## Phase 3 status

- `shared-types` exposes a 250-country catalog (ISO alpha-2, English name, region, aliases and
  native flag aspect). `countries-list` supplies names/continents and `svg-country-flags`
  supplies public-domain SVGs; the two entries without flag artwork are excluded. Region data is
  generated, not hand-maintained: `pnpm gen:countries`.
- `pnpm gen:flags` rasterizes every SVG to a 512×288 PNG with alpha, preserving the native aspect
  with transparent contain bars (`assets/flags/LICENSES.txt` records the sources). `pnpm
check:flags` (also part of `pnpm test`) fails if a catalog flag is missing, has the wrong size,
  is fully transparent or has an orphan PNG.
- `/flags` is the Flag Lab: it builds four 2048×1152 atlases (8×8 cells of 256×144 with a 2 px
  gutter) and renders every country on an instanced marble with the selected glass/glossy/matte
  preset. The orientation check compares the source PNG with the sphere band so top/bottom and
  left/right can be reviewed. Screenshots are written by the Playwright spec.
- Marble materials use `MeshPhysicalMaterial` with clearcoat; per-instance attributes carry the
  flag UV rect, band spans and secondary color. Outside the band the sphere keeps the
  deterministic secondary color, so non-4:3 flags (Switzerland, Nepal, Qatar) are not stretched.
- `/projects/:projectId/designer` creates races and edits the roster: searchable region-filtered
  country picker, 2–100 participant limit, per-participant primary/secondary colors, material
  and marble size, plus save/reload with a config hash. `PUT /api/races/:raceId/participants`
  replaces the list in one transaction, assigns `seedIndex` from array order and rewrites the
  race `configJson`, `configHash` and `participantCount`. Duplicate countries, unknown catalog
  codes, malformed colors and lists above 100 are rejected with 400 responses; nothing is
  silently truncated.
- Round-trip coverage: the API integration test saves and reloads a 20-country roster, asserts
  exact colors/material/size/order and that re-saving is deterministic. The Playwright designer
  spec selects 20 countries through the UI, edits two, reloads and verifies both the DOM and the
  API response.
- Implementation choices recorded in the docs: `svg-country-flags` supplies the native flag
  aspects, marble presets use clearcoat instead of transmission, and atlas slots follow catalog
  order in the Flag Lab and `seedIndex` order in races (docs/08 §8.3.1, §8.3.3).
- Not included yet: race rules/templates, video capture, thumbnails and YouTube.
  `ffprobe.exe` is still missing next to `ffmpeg.exe`; install it before Phase 7.

## Phase 2 status

- Simulation runs at a fixed `1/60 s` step; rendering interpolates between snapshots, so display
  refresh rate cannot change race state. `SimulationRunner` catches up at most five steps and
  reports dropped time instead of skipping simulation.
- 600-tick checksum tests pass across repeated runs and seeds; frame-rate independence and
  arena containment are covered by Vitest.
- `/simulation` shows 10/20/50/100 marbles with Low/Medium/High presets, pause, single-step,
  reset and measured FPS/frame p95/physics/render/draw-call telemetry.
- `/bench.html` is a standalone diagnostic/benchmark page used by Playwright; it records the
  WebGL renderer, texture limits, software-rendering classification and frame timings.
- Measured on this machine (see `docs/benchmarks.md`): headless Chromium with ANGLE/D3D11 is
  hardware-verified and renders a non-black frame at 720p; the 10/20/50/100-marble runs hold
  30 FPS with physics step p95 of 0.7–2.1 ms (10–50 marbles stay at or below 1.1 ms; 100
  marbles measure approximately 2.0–2.1 ms). Without `--use-angle=d3d11`, headless Chromium
  falls back to SwiftShader on this machine.
- Deliberate deviation from the docs, to review: antialiasing uses the browser default MSAA via
  `antialias: true` for Medium/High rather than the explicit FXAA / measured 2× choice in
  `docs/08` §8.2.1.
- Not included yet: race rules, video capture, thumbnails and YouTube.
  `ffprobe.exe` is still missing next to `ffmpeg.exe`; install it before Phase 7.

See [`docs/06-installation.md`](docs/06-installation.md) for the full installation and
troubleshooting notes.

# marble-studio
