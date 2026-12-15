# 5. Module Responsibilities

Fourteen modules are required. Each has one owner in the UI and one owning package or service
so logic does not leak between screens.

| # | Module | UI route | Primary packages / services | Phase |
| --- | --- | --- | --- | --- |
| A | Dashboard | `/` | web `features/dashboard`, API `dashboard` | 1 |
| B | Project Management | `/projects`, `/projects/:id` | API `projects`, web `features/projects` | 1 |
| C | Race Designer | `/projects/:id/designer` | `shared-types` configs, `race-engine` validation | 1/5 |
| D | Country & Marble Manager | inside designer | `shared-types/countries`, `three-engine/materials`, `assets/flags` | 3 |
| E | Track Builder | `/projects/:id/track` | `three-engine/track`, `shared-types` track config | 4 |
| F | Obstacle Library | track builder panel | `obstacle-library`, `three-engine`, `physics-engine` | 4 |
| G | 3D Simulation Engine | viewport component | `simulation-core`, `physics-engine`, `three-engine` | 2 |
| H | Race Engine | HUD + results | `race-engine` | 5 |
| I | Camera System | `/projects/:id/cameras` | `camera-system`, `three-engine` | 6 |
| J | Video Production | `/projects/:id/production` | API `render-jobs`, `render-worker`, `video-engine` | 7/8 |
| K | Audio Manager | inside production | `audio-engine`, FFmpeg mix graph | 8 |
| L | Thumbnail Studio | `/projects/:id/thumbnails` | web canvas layer engine, API `thumbnails` | 9 |
| M | YouTube Manager | `/youtube` | API `youtube`, native `fetch` Google REST client, web `features/youtube` | 10 |
| N | Settings | `/settings` | API `settings`, env validation | 1 |

## A. Dashboard

Owns aggregate visibility only; it never computes race physics.

- Counts: projects, races, completed videos, queued/running render jobs, failed jobs, uploaded
  videos. All from SQL aggregates.
- Recent projects (last opened/updated), recent exports, storage usage computed from
  `VideoExport.bytes`, `Thumbnail` files and the storage directory size.
- Sidebar navigation and responsive layout; dark premium theme; meaningful empty states.
- Acceptance: every number is backed by the database; no placeholders; refresh updates after
  job events; usable at 1280×720 and 1920×1080.

## B. Project Management

- Create, rename, edit description, duplicate, archive/delete, open.
- Duplicate copies project config, races, participants, tracks and thumbnails, but **not**
  traces, renders or uploads.
- Save race templates inside a project; templates are versioned configs with names.
- Track project status (`DRAFT`, `ACTIVE`, `ARCHIVED`) and last-modified time.
- Delete is confirmed and cascades database rows; associated files are deleted only after the
  user confirms file removal.
- Acceptance: CRUD covered by API integration tests; duplicate produces independent IDs;
  deleted projects disappear from dashboard counts.

## C. Race Designer

Owns the race **configuration**, not the race **rules implementation**.

- Fields: name, description, race type, participant count, country selection, marble size and
  mass, starting formation and positions, gravity, physics settings, duration, elimination
  conditions, rounds, difficulty, random seed.
- Six reusable templates: 20 Countries Extreme, 50 Countries Survival, 100 Countries Ultimate,
  Last Country Standing, Impossible Obstacle Challenge, World Championship.
- Validation: participant count matches participants; seed required (generated if empty);
  elimination rule compatible with mode; max duration and tick cap warning.
- Saving writes `RaceConfigV1`, `configHash`, denormalized participant rows and `seed`.
- Acceptance: invalid configs are rejected in UI and API with field-level errors; loading a
  saved race reproduces the same config hash.

## D. Country & Marble Manager

- Country catalog: ISO alpha-2, name, flag asset, region; searchable and filterable.
- Flag texture pipeline: 512×288 PNG per country, mapped onto a sphere with correct
  orientation; material presets (glass, glossy, matte) and secondary color.
- Custom colors/appearance per participant, within validated ranges.
- Marble identity is snapshotted per participant: `countryCode`, `displayName`, `seedIndex`,
  `marbleSize`, `marbleMass`, `colorPrimary`, `colorSecondary` and the `material` stored in
  `appearanceJson`, duplicated in `Race.configJson`. Flag artwork, its texture path and the
  native `aspect` are **not** snapshotted; they are resolved from the live country catalog and
  `assets/flags` at render time. Regenerating flags can therefore change how a saved race
  looks, while its colors, size, mass and material stay fixed; catalog codes are validated
  only when the roster is saved.
- Acceptance: all catalog entries render without missing textures; selection UI is keyboard
  accessible; texture orientation is verified on a test grid.

## E. Track Builder

- Environments: Stadium, Futuristic Arena, Space, Lava, Industrial, Colorful Obstacle Arena.
- Components: straights, curves, spirals, funnels, slopes, loops, bridges, starting gates,
  finish lines, elimination zones.
- Editing: place, move, rotate, scale, snap, duplicate, delete; live preview of geometry.
- Import user GLB models from `assets/models` with a validation report (units, collider
  conventions, triangle budget).
- Saves one versioned `TrackConfigV1` document; generates collider geometry deterministically.
- Acceptance: a track can be built, saved, reloaded and simulated with stable collision; GLB
  import failures show actionable errors.

## F. Obstacle Library

- Built-ins: rotating hammers, spinning wheels, rotating arms, moving platforms, moving walls,
  moving gates, rotating cylinders, falling platforms, bouncing pads, funnels, narrow bridges,
  elimination holes, swinging obstacles.
- Each definition provides: parameter schema (position, rotation, scale, speed, direction,
  collider, difficulty, movement behavior), deterministic kinematic motion, collider
  descriptor and visual descriptor.
- Registry pattern: adding an obstacle registers a definition; the simulation loop and track
  config schema remain unchanged.
- Acceptance: all built-ins instantiate in the track builder and physics; new definitions are
  covered by a registry test; unknown keys fail validation rather than crashing.

## G. 3D Simulation Engine

- Composes Three.js rendering and Rapier physics; fixed 60 Hz simulation independent of
  display refresh; interpolation for smooth visuals.
- Deterministic build order, seeded randomness, no external state.
- Separates simulation state from rendering state; no database or React access.
- Instanced marbles, generated track meshes, environment lighting, configurable quality.
- Acceptance: 10/50/100-marble demo scenes run with measured step/draw timings recorded in
  `docs/benchmarks.md`; stepping 600 ticks with a fixed seed produces identical checksums.

## H. Race Engine

- Participant spawning, countdown, progression, leaderboard, elimination detection, round
  progression, winner detection, final results.
- Modes: last marble standing, finish-line, multi-round elimination, survival, tournament.
- `MULTI_ROUND` keeps running rounds until one survivor remains or the configured round budget
  is exhausted; it never schedules a one-marble heat, and an all-fall round ends the series
  without a champion instead of inventing one.
- `TOURNAMENT` advances exactly one representative per heat. When every marble in a heat falls,
  the last-eliminated marble advances by the documented placement order; the heat still reports
  no winner, so the bracket never fabricates one.
- The replay live board shares one ranking policy with the final standings (finishers by
  arrival, active marbles by height, eliminations latest-first) and switches to official
  placement once a heat ends.
- Eliminations follow the selected mode's rules (fall threshold, finish order, timer). No
  random elimination unless a mode explicitly defines it.
- Emits typed events consumed by HUD, audio and trace.
- Acceptance: unit tests per mode cover tie-breaks, simultaneous eliminations and winner
  ordering; results match the trace's final standings.

## I. Camera System

- Rigs: stadium, top-down, follow, marble tracking, finish line, cinematic, free. Each rig ships
  a preset pose, and every shot interpolates from→to poses (yaw, pitch, distance, zoom, FOV,
  target offset) anchored to the field, start, finish, current leader or a specific marble.
- Timeline: ordered shots with per-shot duration, easing (`linear`, `ease-in`, `ease-out`,
  `ease-in-out`, `smoothstep`) and cut/smooth transitions that blend from the previous shot's
  end pose. Landscape 16:9 and vertical 9:16 presets change only the projection, never the
  timeline.
- Evaluation lives in the pure `camera-system` package and is a function of absolute seconds,
  not frame counters: preview and the future render runtime share one evaluator, so the same
  sequence and time produce the same camera transform.
- Slow-motion replay evaluates the camera and the trace at a scaled rate; HUD previews include
  title, live leaderboard and elimination banners.
- One `CameraSequenceV1` is stored per race (canonical JSON plus SHA-256 config hash) and
  round-trips exactly through `GET/PUT/DELETE /api/races/:id/camera`.
- Acceptance: a six-shot default tour previews over a stored trace; vertical framing keeps the
  anchor inside the frame at sampled timestamps; save/load returns a byte-identical canonical
  document.

## J. Video Production

- UI: create long-form (1920×1080 16:9) or Shorts (1080×1920 9:16) jobs; choose camera sequence,
  overlays, intro/outro, audio, filename; view progress, logs, cancel, download.
- Worker: trace replay, frame capture, encoding, muxing, cleanup, retry.
- Overlays: race title, participant labels, elimination announcements, leaderboard, winner
  celebration, countdown.
- Guarantees: dashboard remains responsive; progress is streamed; no full-video RAM buffering;
  cancel works within one frame.
- Acceptance: 60-second 1080p60 landscape and vertical MP4s are produced from a real race with
  audio; logs and outputs are recorded; a cancelled job leaves no temp files.

## K. Audio Manager

- Background music slots (intro, race, outro), collision/obstacle effects, countdown,
  elimination, winner celebration.
- Volume, fade, ducking under announcements, -14 LUFS loudness target.
- Preview via WebAudio; offline mix via an FFmpeg filter graph generated from the same cue
  timeline.
- Licensing gate: assets without a license record cannot be selected or exported.
- Acceptance: cue timings align with trace events; preview and exported audio use the same cue
  data; mute/solo works in preview.

## L. Thumbnail Studio

- 1280×720 canvas editor with layers: background (environment still or imported image), flag
  badges, marble cutouts, obstacle elements, text, shapes, glow/shadow effects.
- Winner emphasis, typography presets, alignment guides, undo/redo, zoom.
- Export PNG (under 2 MB target) and JPG; save/load versioned thumbnail configs; optional
  capture of a still from a render trace.
- Acceptance: exported files are exactly 1280×720; text renders with bundled OFL fonts; saved
  configs reload identically.

## M. YouTube Manager

- Server-side OAuth 2.0 connection, encrypted token storage, channel list and revocation.
- Upload preparation: title, description, tags, category, playlist, privacy, schedule, custom
  thumbnail; manual approval required before upload.
- Resumable upload, progress, retry, history, error reporting; default privacy `private`.
- Acceptance: an unapproved upload cannot start; a real test upload succeeds to a private or
  unlisted video; tokens never appear in network responses; revoked accounts are flagged.

## N. Settings

- Quality presets and defaults, storage root display, FFmpeg detection, encoder preference,
  API/worker ports (read-only display where env-driven), cache cleanup, theme.
- Environment validation at API/worker startup with clear messages for missing FFmpeg or
  invalid paths.
- Acceptance: invalid env values fail fast; settings persist; cleanup reports bytes freed.

## Ownership rules

- The designer edits configs; it never implements elimination rules.
- The race engine decides outcomes; it never draws anything.
- The camera system computes transforms; it never renders or captures.
- The video production UI requests jobs; only the worker launches browsers and FFmpeg.
- The dashboard reads aggregates; it never mutates race or render state.
- Only the API touches Prisma; only the worker touches FFmpeg and Playwright.
