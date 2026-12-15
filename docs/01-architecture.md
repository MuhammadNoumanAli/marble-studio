# 1. Final Architecture

Marble Studio is a local-first monorepo with three runnable apps and ten shared packages.
The browser provides live preview and all editing; Node owns persistence, orchestration and
video production. Every video is produced by deterministic simulation + WebGL rendering +
FFmpeg encoding — never by an AI video service.

## 1.1 Principles

- **Simulation is not rendering.** Physics, race rules, camera evaluation and pixel output
  are separate stages with explicit data contracts.
- **The trace is the canonical artifact.** A saved `SimulationRun` trace, not the live
  browser, is what gets rendered. Given the same trace and timeline, output bytes are
  reproducible.
- **Configs are versioned, validated data.** Every race, track and thumbnail is JSON with a
  schema version and a canonical hash.
- **Local-first, single-user.** The API binds to loopback. No cloud dependency is required
  except YouTube uploads, which are always manually approved.
- **Stream, don't accumulate.** Frames, logs and uploads are streamed; no full video or frame
  sequence is held in RAM or written as millions of images.
- **No fake state.** Dashboard counters and job states come from the database. Placeholder
  metrics are forbidden.

## 1.2 System context

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Browser (localhost:5173)                                                     │
│                                                                              │
│  React SPA (Vite, Tailwind, shadcn, Zustand)                                 │
│   ├─ Dashboard / Projects / Race Designer / Track Builder / Cameras          │
│   ├─ Live viewport: Three.js scene  ←  Rapier physics (fixed 60 Hz)          │
│   ├─ Thumbnail Studio (Canvas 2D)                                            │
│   ├─ YouTube Manager (metadata + approval UI)                                │
│   └─ /render.html  ← headless entry used by Playwright (no UI chrome)        │
└───────────────┬───────────────────────────────┬──────────────────────────────┘
                │ REST + Socket.IO              │ binary WebSocket (frames)
                ▼                               ▼
┌──────────────────────────────┐   ┌───────────────────────────────────────────┐
│ API (NestJS, 127.0.0.1:4000) │   │ Render worker (Node, 127.0.0.1:4100)      │
│  ├─ Projects/races/tracks    │   │  ├─ job claim/heartbeat (REST to API)     │
│  ├─ Simulations + traces     │   │  ├─ Playwright Chromium → /render.html    │
│  ├─ Render jobs + progress   │◄──┤  ├─ trace replay (no physics)             │
│  ├─ Thumbnails               │   │  ├─ WebCodecs H.264 / JPEG fallback       │
│  ├─ YouTube OAuth + uploads  │   │  ├─ FFmpeg mux + audio mix                 │
│  └─ SQLite via Prisma 7      │   │  └─ progress/cancel/cleanup               │
└──────────────┬───────────────┘   └──────────────────┬────────────────────────┘
               │                                      │
               ▼                                      ▼
        storage/db/marble.db                 storage/renders, storage/exports
```

Live preview uses the same `simulation-core` + `physics-engine` + `three-engine` +
`camera-system` packages as the render page, so what the user previews matches what is
rendered. The render page does **not** re-simulate physics; it reads the trace.

## 1.3 Applications

### apps/web (React 19 + Vite 7)

- Routes: `/` dashboard, `/projects`, `/projects/:id`, `/projects/:id/designer`,
  `/projects/:id/track`, `/projects/:id/cameras`, `/projects/:id/production`,
  `/projects/:id/thumbnails`, `/youtube`, `/settings`.
- `/render.html` is a second Vite entry: a minimal document that mounts the render runtime
  (trace reader, scene, camera timeline, overlay compositor, capture client) with no app
  chrome. Playwright loads it with a job token from the Vite dev server in development, or from
  the built web assets served read-only by the API in production.
- The live simulation loop lives in a plain TypeScript engine instance, not React state.
  Zustand holds configuration, selection and telemetry snapshots at ~10 Hz.
- No secrets. OAuth tokens and FFmpeg paths stay server-side.

### apps/api (NestJS 12)

- REST API under `/api`, Socket.IO gateway under `/events`, static read-only serving of
  `storage/` with path containment checks.
- Owns all Prisma access. The render worker never touches SQLite directly; it claims jobs and
  reports progress through internal endpoints protected by a worker token.
- Trace generation (Node-side Rapier) can run inside the API process or be delegated to the
  worker as a preparation stage. The job's `PREPARING` stage owns it, so heavy work never
  blocks HTTP handlers.
- Enforces the approval gate: a `YouTubeUpload` cannot leave `AWAITING_APPROVAL` without an
  explicit `POST /api/uploads/:id/approve`.

### apps/render-worker (Node + Playwright + FFmpeg)

- Claims one job at a time, launches Chromium with GPU flags, opens `/render.html?token=…`,
  waits for `ready`, then drives frame-by-frame capture.
- Replays the trace and camera timeline at fixed timestamps; the page encodes frames with
  WebCodecs (`avc1`, Annex-B) and streams chunks over a binary WebSocket to the worker.
  Fallback: JPEG frames over the same socket; FFmpeg reads `image2pipe`.
- Muxes video with the mixed audio track, writes the MP4 to `storage/exports/`, records
  checksum/bytes/duration, and cleans temporary files.
- Supports progress, stage reporting, cancellation (checked every frame), timeout, crash
  recovery and stale-job detection through heartbeats.

Ports: web 5173 (dev), API 4000, worker control/frame WebSocket 4100. All loopback-only.

## 1.4 Shared packages and dependency rules

| Package | Responsibility | May depend on |
| --- | --- | --- |
| `shared-types` | Zod schemas, TS types, enums, country catalog, config migrations, canonical hashing helpers | zod only |
| `simulation-core` | Seeded PRNG, fixed-timestep loop, snapshot/trace writer, simulation versioning | shared-types |
| `physics-engine` | Rapier world, colliders, stepping, body-state extraction, deterministic insertion order | simulation-core, shared-types |
| `race-engine` | Race modes, countdown, elimination, rounds, leaderboard, winner, event emission | simulation-core, shared-types |
| `obstacle-library` | Obstacle registry: param schemas, collider descriptors, deterministic motion behavior, visual descriptors (rendered by `three-engine`) | shared-types only |
| `three-engine` | Scene/renderer setup, track mesh generation, marble materials and flag textures, environments, instancing | shared-types, three |
| `camera-system` | Rig presets, keyframe timeline, interpolation, aspect presets, follow logic | shared-types, three (math only) |
| `video-engine` | Timeline/overlay composition, intro/countdown/outro, frame capture protocol, FFmpeg argument builder, audio mix graph | shared-types, three-engine, camera-system |
| `audio-engine` | Event → audio cue mapping, WebAudio preview mixer, cue timeline for FFmpeg | shared-types |
| `ui` | shadcn primitives, theme tokens, layout shells, shared form controls | React, Tailwind |

Hard rules:

- `simulation-core`, `physics-engine`, `race-engine` and `shared-types` must be importable in
  Node with no DOM or WebGL dependency.
- `three-engine` never imports React and never reads the database.
- Obstacles are described as data (parameter schema, collider descriptor, motion function,
  visual descriptor). `physics-engine` turns descriptors into Rapier bodies; `three-engine`
  turns them into meshes. Adding an obstacle means registering a definition, not editing the
  simulation loop.
- `video-engine` exposes two entry points: `video-engine/browser` (capture, compositing) and
  `video-engine/node` (FFmpeg arguments, audio graph, file naming) so the worker does not pull
  browser code and vice versa.
- `apps/*` may compose packages; packages never import from `apps/*`.
- Dependency cycles are forbidden (enforced by package lint in Phase 1).

## 1.5 Core runtime flows

### A. Authoring and live preview

1. Web loads project, race, track and participants from REST.
2. User edits configs; Zod validates on the client; the same schema validates on the server.
3. When preview starts, the web builds a seeded `Simulation` from the config.
4. The render loop accumulates real time and steps physics at a fixed `1/60 s` (max 5 catch-up
   steps). Rendering interpolates between the last two snapshots.
5. Race events (eliminations, checkpoint crossings, finish) flow to the HUD and audio cues.
6. Saving persists configs with `configVersion` and canonical `configHash`.

### B. Simulation run (trace production)

1. `POST /api/races/:id/simulate` creates a `SimulationRun` (`QUEUED`).
2. The worker claims it as the first stage of the render job, or runs a standalone simulation.
3. Node imports `simulation-core` + `physics-engine` (Rapier WASM), builds the world in a
   deterministic order (participants by `seedIndex`, obstacles by track order), and steps at
   `1/60 s` until the race-end rule fires or the tick cap is hit.
4. Every tick writes marble transforms (`pos3 + quat4`, float32) plus race events to
   `storage/projects/<projectId>/runs/<runId>.mst`; a SHA-256 checksum and final standings are
   stored in the database.
5. A run is reusable: the same race + config hash + seed + simulation version reuses the
   existing trace unless the user explicitly re-simulates.

### C. Video render

```
QUEUED → PREPARING → RENDERING → MUXING → COMPLETED
                     ↘ CANCELLING → CANCELLED
                     ↘ FAILED (with logs)
```

1. User chooses preset (long-form or Shorts), camera sequence, overlays, audio and metadata.
2. `POST /api/races/:id/render-jobs` validates free disk space and enqueues.
3. Worker claims the job atomically, generates/loads the trace, launches Playwright, and opens
   the render page with a single-use token.
4. Page loads fonts, textures, trace and audio cue metadata; signals `ready`.
5. For each output frame `n` at `t = n / fps`, the page reads the trace (interpolated),
   evaluates the camera timeline, draws scene + overlays into the capture canvas, and encodes.
   Chunks are streamed to the worker; memory stays bounded.
6. Worker muxes with FFmpeg using the hardware encoder when available (`h264_qsv` →
   `h264_mf` → `libx264`), mixes audio, writes MP4, verifies with `ffprobe`, updates the job.
7. Progress events are pushed to the web through Socket.IO; cancellation flips a flag the
   worker checks every frame; temp directories are removed on every terminal state.

### D. YouTube upload

1. User connects a channel through server-side OAuth 2.0 (offline access, PKCE, state).
2. Tokens are encrypted with AES-256-GCM using `TOKEN_ENCRYPTION_KEY`; only the API decrypts.
3. User prepares title/description/tags/category/playlist/privacy/schedule and picks an
   exported MP4 + thumbnail.
4. The upload record starts in `DRAFT`; the UI requires an explicit **Approve & upload**
   action → `AWAITING_APPROVAL` → `UPLOADING`.
5. Resumable upload progress is reported via REST + Socket.IO; failures are retryable; the
   thumbnail is set after the video exists. History is persisted.
6. Upload drafts can be edited or cancelled before approval. The Google client uses Node's native
   `fetch` against the OAuth and YouTube REST endpoints (no `googleapis` dependency), with
   endpoint overrides so integration and E2E tests run against a deterministic mock server.

## 1.6 Data contracts

### Trace bundle (`*.mst` + `*.events.jsonl`, format version 1)

`docs/08-performance.md` §8.5 is the normative trace contract and supersedes the earlier
compact sketch in this section. In summary, a simulation run produces two files:

- `<runId>.mst`: a 40-byte little-endian header (`MST1`, format version, flags, dt numerator and
  denominator, marble count, snapshot interval, snapshot count, simulation version code, a
  64-bit seed, metadata length, event count), UTF-8 JSON metadata with the participant table,
  then tick-stamped snapshots of `float32` position and normalized `xyzw` quaternion per marble,
  then a 32-byte SHA-256 footer over all preceding `.mst` bytes.
- `<runId>.events.jsonl`: a JSONL header line plus bounded event records ordered by
  non-decreasing tick.

`SimulationRun.traceChecksum` stores the combined checksum
`sha256("MST-TRACE\0" || mstBytes || eventsBytes)`; `traceBytes` stores both file sizes.
`durationTicks = snapshotCount × snapshotIntervalTicks`; readers reject unknown format and
simulation versions, validate lengths, ticks, participant slots and checksums before replay.
Multi-round and tournament runs are one continuous trace with per-heat tick ranges; the series
annex in §8.5.11 defines hidden slots, countdown snapshots and advancement records.

### Canonical config hash

`sha256(JSON.stringify(canonicalize(config)))` where object keys are sorted and numbers are
normalized. Stored on `Race`, `Track` and `SimulationRun`; used for reuse and cache validation.

### REST (v1, prefix `/api`)

```
GET    /health
GET    /dashboard

GET    /projects                 POST /projects
GET    /projects/:id             PATCH /projects/:id        DELETE /projects/:id
POST   /projects/:id/duplicate

GET    /projects/:id/races       POST /projects/:id/races
GET    /races/:id                PATCH /races/:id           DELETE /races/:id
POST   /races/:id/simulate       GET /races/:id/runs
GET    /runs/:id                 GET /runs/:id/trace        (full file; §8.5.10)
GET    /runs/:id/events          GET /runs/:id/events/raw   (JSONL sidecar)
GET    /runs/:id/heats           (persisted multi-round/tournament heats)

GET    /projects/:id/tracks      POST /projects/:id/tracks
GET    /tracks/:id               PATCH /tracks/:id          DELETE /tracks/:id
GET    /obstacles

POST   /races/:id/render-jobs    GET /render-jobs
GET    /render-jobs/:id          POST /render-jobs/:id/cancel
GET    /render-jobs/:id/logs     GET /render-jobs/:id/download

GET    /media-assets             POST /media-assets         DELETE /media-assets/:id

GET    /projects/:id/thumbnails  POST /projects/:id/thumbnails
GET    /thumbnails/:id           PATCH /thumbnails/:id
DELETE /thumbnails/:id           POST /thumbnails/:id/export
GET    /thumbnails/:id/file
POST   /projects/:projectId/thumbnails/assets

GET    /youtube/connect          GET /youtube/oauth/callback
GET    /youtube/accounts         DELETE /youtube/accounts/:id
GET    /uploads                  POST /uploads
GET    /uploads/:id              PATCH /uploads/:id
POST   /uploads/:id/approve      POST /uploads/:id/cancel

GET    /settings                 PATCH /settings
```

Internal worker endpoints (`/api/internal`, worker token): `POST /jobs/claim`,
`POST /jobs/:id/heartbeat`, `POST /jobs/:id/status`, `POST /jobs/:id/log`.

### Socket.IO events (`/events`)

`job.updated`, `job.progress`, `simulation.updated`, `simulation.progress`, `upload.updated`,
`upload.progress`, `system.stats`, `worker.status`.

### Render page ↔ worker WebSocket (`ws://127.0.0.1:4100/render`)

Text control messages: `ready`, `configure`, `capture`, `progress`, `error`, `done`, `cancel`.
Binary messages: `[4-byte frame index][encoded chunk]` for WebCodecs or `[4-byte frame
index][JPEG bytes]` in fallback mode.

## 1.7 Determinism and reproducibility

- Fixed timestep `1/60 s`, Rapier `@dimforge/rapier3d-compat` pinned, single-threaded WASM.
- Deterministic construction order: participants sorted by `seedIndex`; obstacles by their
  order in the track config; stable IDs for bodies.
- Seeded PRNG (`sfc32` or `mulberry32`) in `simulation-core`; all stochastic behavior is
  derived from the race seed. Nothing calls `Math.random()` in simulation or race logic.
- The trace plus `simulationVersion`, config hash and seed identifies a run. Re-simulation on
  the same machine/version reproduces the trace checksum; the renderer only depends on the
  trace, so video output does not depend on runtime physics differences.
- Constraints are documented in `04-database-schema.md` and surfaced in the UI when a run was
  produced by a different simulation version.

## 1.8 Failure handling

| Failure | Detection | Response |
| --- | --- | --- |
| Worker crash | Missing heartbeat past TTL | Job returns to `QUEUED`, attempt incremented; max 3 attempts |
| Browser/WebGL crash | Playwright `page` crash event | Fail job with logs; retain trace; suggest lower preset |
| Encoder unavailable | FFmpeg probe | Fallback chain QSV → MF → libx264; log chosen encoder |
| Disk full | Pre-flight and per-frame free-space check | Abort before corruption, mark `FAILED` with actionable message |
| Cancellation | Flag set via API | Stop capture, kill FFmpeg, delete temp, `CANCELLED` |
| Trace mismatch | Header/checksum validation | Regenerate run; never render a corrupt trace |
| OAuth token revoked | 401 from Google | Mark account `REAUTH_REQUIRED`; keep upload as draft |
| Upload network loss | Resumable offset | Resume from offset; exponential backoff, manual retry |

All terminal states clean temporary files. Logs are capped and stored per job.

## 1.9 Security boundaries

- API and worker listen on `127.0.0.1` only. CORS allows the dev origin and the built web
  origin; no wildcard.
- Render job tokens are random 32-byte values, scoped to one job, expiring after the job.
- Static file serving resolves real paths and rejects traversal outside `storage/`.
- YouTube tokens are encrypted at rest; client secrets and encryption keys live only in
  `.env` (git-ignored). The frontend never receives tokens or the FFmpeg path.
- Uploads require explicit approval; default privacy is `private`.
- Render page runs with a minimal Chromium profile, no extensions, no remote navigation.

## 1.10 Out of scope (for now)

- Multi-user accounts, remote hosting, cloud rendering.
- Redis/BullMQ or other external queues.
- Blender automation inside the app (models are imported as GLB; creation stays in Blender).
- AI-generated footage or AI voice-over.
- Native desktop packaging (possible later; browser-first is required now).
