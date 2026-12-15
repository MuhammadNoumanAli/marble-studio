# 7. Development Roadmap

Each phase ends with verification, a short report and an explicit approval gate. No phase
starts before the previous one is approved ("Do not move to the next phase without approval").

Effort is expressed in focused development days on this machine and excludes render wall-clock
time. Estimates are ranges, not commitments.

## Phase 1 — Foundation, monorepo, database, dashboard (~2–3 days)

Scope

- pnpm workspace, root scripts, strict TypeScript, ESLint/Prettier, `.env.example`, `.gitignore`.
- `shared-types` base (IDs, enums, Zod primitives, canonical hash), `ui` theme and layout.
- Prisma 7 schema, first migration, seed of built-in obstacle metadata only.
- Nest API: health, dashboard aggregates, projects/races/tracks CRUD skeleton with Zod
  validation and error filters; Socket.IO gateway skeleton.
- Web: app shell, sidebar, dark theme, dashboard with real database counts, project list and
  create/rename/delete flows.
- Scripts: `probe-ffmpeg`, `check-disk`; Vitest and Playwright smoke tests; README quick start.

Exit criteria

- `pnpm dev` runs web + API; dashboard loads with zeroed counts from the database.
- Project CRUD works end-to-end and is covered by API integration tests and one Playwright test.
- `pnpm db:migrate` succeeds from an empty checkout; the generated ESM client imports from the
  API build.
- Type-check, lint and unit tests pass with real exit codes.
- Startup commands are documented and verified; no placeholder metrics anywhere.

Not included: Three.js, physics, flags, renders.

## Phase 2 — Three.js + Rapier integration (~3–4 days)

Status: **completed** — accepted 2026-12-13 after the Phase 2/3 completion audit at commit
`bac76ae`. Benchmarks, determinism and headless WebGL checks passed; measurements are in
`docs/benchmarks.md`.

Scope

- `physics-engine`: Rapier world, fixed 60 Hz stepping, deterministic body insertion, CCD,
  marble bodies, simple arena colliders.
- `three-engine`: renderer with quality presets, instanced marbles, lighting, basic arena,
  debug stats (sim ms, draw ms, FPS, body count).
- `simulation-core`: seeded PRNG, accumulator loop, interpolation, snapshot extraction.
- Live viewport route with 10 marbles; pause/step/reset; camera is temporarily fixed.
- Headless WebGL probe using Playwright with `--use-angle=d3d11` and fallback flags.
- Benchmark script for 10/20/50/100 marbles; first entries in `docs/benchmarks.md`.

Exit criteria

- Simulation is independent of frame rate and reproducible for 600 ticks (checksum test).
- 10 marbles run smoothly at the chosen preview preset; 50/100 measurements are recorded even
  if slow, with honest limits.
- Headless Chromium renders a non-black frame; capture path for Phase 7 is considered viable.
  If not, an architecture note proposes a fallback before Phase 7 starts.

## Phase 3 — Countries, flags and marble customization (~1–2 days)

Status: **completed** — accepted 2026-12-13 after the Phase 2/3 completion audit at commit
`bac76ae`. The 250-entry catalog, flag textures, atlas and designer persistence passed their
checks.

Scope

- Country catalog (ISO codes, names, regions) and flag rasterization pipeline (512×288 PNG,
  license file).
- Spherical flag mapping, material presets, gloss/clearcoat, orientation validation grid.
- Searchable multi-select with count limits, custom colors and appearance persistence on
  `RaceParticipant`.
- Designer section for participants; saved race reloads identical appearance.

Exit criteria

- No missing textures across the catalog; a texture-orientation test page is reviewed.
- Selecting 20 countries and saving/reloading preserves flags and colors exactly.
- Participant count validation prevents silent truncation.

## Phase 4 — Track builder and obstacle library (~4–6 days)

Status: **implemented** — pending acceptance review. Environments, ten segments, the 13-obstacle
registry, shared collider/preview geometry, `TrackConfigV1` persistence and GLB validation are in
place; the Phase 4 exit criteria are covered by Vitest, API integration and Playwright tests.

Scope

- Six environments; track components (straight, curve, spiral, funnel, slope, loop, bridge,
  start gate, finish line, elimination zone) with snapping and live geometry preview.
- Obstacle registry with definitions: hammers, spinning wheels, rotating arms, moving
  platforms, moving walls, moving gates, rotating cylinders, falling platforms, bouncing pads,
  funnels, narrow bridges, elimination holes, swinging obstacles.
- Collider generation, kinematic behavior, difficulty metadata, inspector panel.
- Track save/load as `TrackConfigV1`; GLB import and validation report.

Exit criteria

- A test track containing at least eight component types and five obstacles simulates with
  stable collisions and no falling-through.
- Adding a sample obstacle definition requires no simulation-loop change and passes registry
  tests.
- Invalid GLB or unknown obstacle keys produce actionable validation errors.

## Phase 5 — Race engine, elimination, results (~3–4 days)

Status: **implemented, remediation applied** — pending acceptance review of the remediation
described below.

Implemented

- Five modes (`LAST_STANDING`, `FINISH_LINE`, `MULTI_ROUND`, `SURVIVAL`, `TOURNAMENT`) on one
  heat state machine: countdown → start → elimination/finish → winner → celebration. Rules
  ignore touches and falls until the countdown ends.
- Real multi-round execution: rounds run until one survivor remains (the champion) or the
  configured round budget is exhausted, and a round is never reduced to a one-marble heat, so
  a small field can finish early. Qualifiers advance by `ceil(n/2)` per non-final round, the
  final executed round advances exactly one winner, and round planning is never mistaken for
  execution. The standard 10→5→3 series still executes every configured round.
- Real tournament execution: deterministic snake split into heats (`tournamentHeatSize`,
  default 8), exactly one representative advances per heat — the heat winner, or the
  last-eliminated marble when every marble in the heat fell (documented policy, never a
  fabricated winner) — byes run as real 1-marble heats, bracket and heat history preserved
  and persisted; supported up to 32 participants (series limit).
- Participant identity is preserved across rounds via original `seedIndex`; heat seeds derive
  from `(seed, round, heat)` through BigInt, so repeat runs are byte-identical.
- Countdown gate lives in the simulation timeline: snapshot poses are frozen for
  `countdownTicks`, `race.countdown`/`race.start` fire on the right ticks, and the trace and
  replay show the same countdown independent of frame rate.
- MST1 trace bundle per `docs/08-performance.md` §8.5: 40-byte header, JSON metadata,
  tick + `7×N` float32 snapshots, SHA-256 footer, JSONL event sidecar, combined
  `MST-TRACE\0` checksum; explicit format version, length/structure validation, truncation
  and corruption detection, and participant-count checks.
- `SimulationHeat` persistence for every heat of every mode, plus `SimulationRun` reuse by
  canonical `configHash`, `{ force: true }` re-simulation to the same checksum, per-race
  simulation mutex, and temp-file + rename atomic writes with cleanup on failure.
- Finish-line timeout policy: finishers rank by arrival; among non-finishers at `TIME_LIMIT`
  the greatest progress wins, ties by `seedIndex` (not seed 0).
- Race Day screens: single-race, multi-round and tournament results; replay interpolates
  with slerp, verifies the combined bundle before playback, exposes per-heat countdown,
  series heat table and champion, and hides finished/eliminated and non-participating slots.
- Race status lifecycle (`DRAFT | READY | SIMULATING | COMPLETED | ARCHIVED`) matches the
  simulation lifecycle.
- Six race templates from the brief ship as `race-engine` presets and are covered by template
  tests.

Verified

- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` and `pnpm test:e2e` pass with
  real exit codes; counts are recorded in the Phase 5 acceptance report.
- Unit coverage: heat elimination ordering, duplicate prevention, finish detection, completion,
  duration clamp, time-limit ordering, countdown gating at 0 s and 3 s, series advancement,
  duplicate-advancement rejection, byes and odd groups, tie-breaks, bracket sizes and champion
  consistency, tournament all-fall advancement, live-board ordering, trace header/footer,
  checksum verification, truncation, corruption, unsupported versions and participant mismatch.
- API integration coverage: finish-line and elimination-zone races, multi-round and tournament
  persistence, small multi-round convergence (2 and 3 participants), run reuse/force, concurrent
  simulation requests, forced-failure cleanup with a READY restore and GLB rejection.
- Playwright race-day spec runs all three workflows (single race with 3 s countdown,
  10→5→3 multi-round, 5-participant tournament with byes and champion) and recomputes the
  footer and combined checksums in the browser.
- Determinism: same seed/config/track/rules reproduce standings and the trace checksum.

Deferred to Phase 7

- HTTP Range, ETag, HEAD and render-worker token authentication on the trace endpoints. Phase 5
  serves complete files from the unauthenticated local-development API and the browser verifies
  the footer and combined checksum before playback; `docs/08-performance.md` §8.5.10 records
  this deferral explicitly and keeps the Phase 7 Range/token contract normative.

Still unsupported (out of Phase 5 scope, not regressions)

- Camera systems, camera timelines, video capture/rendering, audio production, thumbnails and
  YouTube upload — all belong to Phases 6–10.
- Series rosters above 32 participants.

Exit criteria

- Unit tests cover each mode, ties, simultaneous eliminations and winner ordering.
- The same seed/config reproduces the trace checksum on this machine.
- Results screen matches final trace standings; no random elimination outside mode rules.

## Phase 6 — Camera system and cinematic presentation (~3–4 days)

Status: **implemented** — pending acceptance review.

Scope

- Rigs: stadium, top-down, follow, marble tracking, finish line, cinematic, free.
- Timeline editor with keyframes, shot durations, easing, transitions, zoom, slow-mo replay.
- Landscape 16:9 and vertical 9:16 framing guides; camera sequences saved with the race.
- HUD overlays: labels, leaderboard, elimination banners (preview versions).

Implemented

- The pure `camera-system` package (Three math only) defines the seven rigs with preset poses and
  evaluates `CameraSequenceV1` as a function of absolute seconds: end clamping, shot lookup,
  easing, pose interpolation and optional smooth transitions blended from the previous shot's
  end pose. Projection/framing helpers share a perspective camera, so tests sample the anchor in
  the 16:9 and 9:16 frames without a browser.
- The timeline model in `shared-types` stores ordered shots (id, name, rig, duration 0.5–60 s,
  easing, cut/smooth transition, from→to poses), pose anchors (`field`, `start`, `finish`,
  `leader`, `marble` with seed), yaw/pitch/distance/zoom/FOV/target offset, aspect and overlay
  toggles. The same strict Zod schema validates in the browser and the API: unique shot ids,
  1–40 shots, and a marble anchor requires a seed.
- The default sequence is a six-shot tour (stadium 5 s → top-down 4 s → follow 6 s → marble
  tracking 4 s → finish line 5 s → cinematic 5 s, 29 s total) with short smooth transitions.
- One sequence is stored per race through `GET/PUT/DELETE /api/races/:id/camera` (Prisma
  `CameraSequence`, canonical JSON plus SHA-256 config hash, upsert on save). `GET` returns 404
  until a sequence exists.
- `/projects/:projectId/cameras` is the editor: race and run pickers, live preview over the
  stored trace using the same evaluator the Phase 7 render runtime will use, 16:9/9:16 switch,
  timeline blocks, shot add/remove/reorder, an inspector for every pose field, overlay toggles,
  scrub/play and 0.25–2× slow motion. The follow/leader anchor tracks the highest active marble
  in the interpolated frame, so the camera and HUD leaderboard agree.
- Race Day's project card opens the editor; replay sampling helpers are shared by the replay and
  camera pages.

Verified

- Unit: schema defaults, limits and unknown keys; sequence duration and clamping; easing
  monotonicity; deterministic repeated evaluation; anchor midpoint/interpolation/resolution and
  fallback; the smooth-transition boundary; every rig finite; vertical framing of all six
  default shots at four sampled timestamps; projection handling behind the camera; track anchor
  derivation.
- API integration: 404 before save, canonical JSON and hash equality, idempotent re-save, changed
  hash after an edit, deep-equality GET, rejection of invalid sequences (marble anchor without a
  seed, zero shots) with 400, and DELETE followed by 404.
- Playwright: creates a real race and trace, opens the editor with the default tour, switches to
  vertical, edits the first shot (duration and rig), saves, verifies the stored document and
  hash, reloads and confirms the same document renders again, then plays the preview.

Exit criteria

- Camera evaluation is deterministic and shared by preview and render page.
- A sequence with at least six shots previews smoothly; vertical framing never clips the main
  subject at sampled timestamps.
- Timeline save/load round-trips exactly.

Not included

- Frame capture, encoding and overlay compositing belong to Phase 7; the editor previews HUD
  elements as DOM overlays rather than composited footage.

## Phase 7 — Offline render worker and frame capture (~4–6 days)

Status: **implemented** — pending acceptance review.

Scope

- Worker skeleton: claim/heartbeat/status/retry, stale-job recovery, single-job concurrency.
- `/render.html` runtime: trace reader, scene mount, camera timeline, overlay compositor,
  ready/handshake protocol, single-use token.
- Playwright launch with GPU flags; WebCodecs H.264 primary path, JPEG fallback; binary
  WebSocket streaming; bounded memory.
- Progress via API/Socket.IO, cancellation, logs, temp cleanup.
- Smoke output: 5–10 second 720p30 video-only MP4.

Exit criteria

- A real race renders to a playable MP4 without audio; frame count and duration verified by
  `ffprobe`.
- Cancel during capture leaves no Chromium or FFmpeg process and no temp directory.
- Worker crash test: job requeues and completes on retry.
- Memory stays bounded during a 60-second capture.

## Phase 8 — FFmpeg, audio and final exports (~4–6 days)

Status: **implemented** — pending acceptance review.

Scope

- Encoder probe QSV → MF → libx264, bitrate presets, `-movflags +faststart`.
- Audio engine: cue timeline from race events, music beds, fades, ducking, loudness normalizing,
  FFmpeg mix graph; WebAudio preview.
- Long-form 1080p60 and Shorts 1080×1920; intro, countdown, title, labels, elimination
  announcements, leaderboard, winner, outro.
- Export records, checksums, download endpoint, storage panel.

Exit criteria

- 60-second landscape and vertical exports with mixed audio, verified by `ffprobe` and manual
  playback.
- Preview audio cue timings match the exported mix at sampled events.
- Chosen encoder and measured encode speed are logged.
- Cancellation and disk-guard still pass with audio enabled.

## Phase 9 — Thumbnail Studio (~2–3 days)

Status: **implemented** — pending acceptance review.

Scope

- Canvas 2D layer editor at 1280×720: backgrounds, flags, marble cutouts, text, shapes, glow,
  shadows, winner emphasis, guides, undo/redo, zoom.
- Capture a still from a trace for background use; save/load versioned configs; PNG/JPG export.

Exit criteria

- Exports are exactly 1280×720 and reload identically from saved configs.
- PNG size target under 2 MB for typical compositions; fonts render correctly after reload.
- No editor state is lost on accidental navigation (draft autosave or warning).

## Phase 10 — YouTube OAuth and upload management (~2–3 days)

Status: **implemented** — pending acceptance review.

Scope

- Google OAuth 2.0 with PKCE/state, offline tokens, AES-256-GCM encryption, channel management.
- Upload records with metadata, tags, category, playlist, privacy, scheduled publishing.
- Resumable upload with progress/retry; thumbnail set; history; explicit approval gate.
- Clear quota and error messaging.

Exit criteria

- An unapproved upload cannot transition to `UPLOADING`.
- A real private/unlisted test upload completes and its thumbnail is set; tokens never appear in
  responses or logs.
- Revoked tokens mark the account `REAUTH_REQUIRED`; history is retained.

## Phase 11 — Performance, optimization, documentation (~3–5 days)

Scope

- Benchmarks at 10/20/50/100 participants for preview and render; thermal and encoder notes.
- Optimize the measured bottlenecks (instancing, shadow policy, geometry, capture path).
- Backup/restore script, storage retention policy, cleanup tooling.
- Final documentation, known limitations, and a reproducible demo project.

Exit criteria

- `docs/benchmarks.md` contains measured numbers for every target count and preset, with
  hardware, versions and dates.
- No claimed performance without a measurement.
- Backup/restore verified on a copy of the database and storage.
- Full test suite passes; startup commands work from a clean clone.

## Approval protocol

At the end of each phase, the report contains:

1. What was built and what was deliberately not built.
2. Commands to run and the exact verification output (tests, checksums, `ffprobe`).
3. Screenshots or short clips where visual behavior matters.
4. Known limitations and risks.
5. Recommended next phase and the approval request.

The next phase starts only after explicit approval. If a phase reveals an architectural problem,
work stops at the gate with options rather than silently redesigning.

## Cumulative estimate

Approximately 31–46 focused days, plus render wall-clock time. The largest schedule risks are
headless WebGL performance on the Intel HD 520 (Phase 2/7) and hardware H.264 encoder
availability (Phase 8); both are tested early enough to adjust presets or the capture strategy
without reworking the architecture.
