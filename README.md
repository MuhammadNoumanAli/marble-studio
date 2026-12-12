# Marble Studio

Local-first marble racing simulation and YouTube production studio. Phase 1 delivered the
monorepo foundation, the SQLite database, a NestJS API with dashboard aggregates and project
CRUD, and a React dashboard shell. Phase 2 adds the fixed-step simulation loop, deterministic
Rapier physics, the Three.js viewport, GPU diagnostics and the first benchmark log. Phase 3 adds
the 250-country catalog, rasterized flag textures, the flag atlas and marble materials, and the
Race Designer roster persistence.

The architecture package lives in [`docs/`](docs/). Scope comes from
[`docs/07-roadmap.md`](docs/07-roadmap.md); measured results live in
[`docs/benchmarks.md`](docs/benchmarks.md).

## Requirements

| Tool    | Version    | Notes                                                                                                                  |
| ------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Node.js | 22.12.0    | `.nvmrc`; `engines` allows `>=22.12.0 <25`                                                                             |
| pnpm    | 12.29.0    | `packageManager` pin; corepack bundled with Node is broken on this machine, install with `npm install -g pnpm@12.29.0` |
| FFmpeg  | 8.x        | `ffmpeg` on `PATH` or `FFMPEG_PATH`; `ffprobe` required from Phase 7                                                   |
| Git     | any recent |                                                                                                                        |

## First-time setup

```powershell
cd D:\wamp64\www\marble-studio
pnpm install
pnpm exec playwright install chromium

Copy-Item .env.example apps\api\.env
# edit apps\api\.env: DATABASE_URL, STORAGE_ROOT, FFMPEG_PATH,
# WORKER_API_TOKEN, TOKEN_ENCRYPTION_KEY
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

| Command              | Action                                                                         |
| -------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`           | Build packages, then watch packages and serve web (5173) + API (4000)          |
| `pnpm build`         | Topological build of packages and apps                                         |
| `pnpm typecheck`     | `tsc --noEmit` in every workspace                                              |
| `pnpm lint`          | ESLint 9 flat config                                                           |
| `pnpm format:check`  | Prettier check                                                                 |
| `pnpm test`          | Package build, Prisma generate, API build, Vitest unit + API integration tests |
| `pnpm test:e2e`      | Rebuild the isolated E2E database, then run Playwright on ports 4400/5273      |
| `pnpm gen:countries` | Regenerate the country catalog from `countries-list` + native flag aspects     |
| `pnpm gen:flags`     | Rasterize every catalog flag to `assets/flags/<code>.png` + `LICENSES.txt`     |
| `pnpm check:flags`   | Verify 250 flags at 512×288 with alpha; runs inside `pnpm test`                |
| `pnpm db:generate`   | Regenerate the Prisma client (ESM)                                             |
| `pnpm db:migrate`    | Apply committed migrations                                                     |
| `pnpm db:seed`       | Upsert built-in obstacle definitions                                           |
| `pnpm probe:ffmpeg`  | Report available H.264 encoders and ffprobe availability                       |
| `pnpm probe:webgl`   | Run the headless/headed WebGL diagnostic matrix and append docs/benchmarks.md  |
| `pnpm bench:sim`     | Benchmark 10/20/50/100 marbles at 720p30 and append docs/benchmarks.md         |
| `pnpm check:disk`    | Report free space against `RENDER_MIN_FREE_GB`                                 |

Ports: web 5173, API 4000 (`/api` prefix), render worker 4100 in Phase 7. The E2E suite starts
its own API and web servers on 4400/5273 against `storage/db/marble-e2e.db`, so it can run
while `pnpm dev` is active and never touches the development database.

## Layout

```
apps/web            React 19 + Vite 7 SPA; /simulation, /flags and /projects/:id/designer
apps/api            NestJS 12 (ESM) REST API + Socket.IO gateway + Prisma 7
packages/shared-types    Zod schemas, enums, canonical JSON/hash, arena, country catalog
packages/simulation-core Seeded sfc32 PRNG, fixed 1/60 s clock, snapshots, checksum
packages/physics-engine  Rapier 0.21 world, demo arena, deterministic marble bodies
packages/three-engine    WebGL2 renderer, quality presets, instanced marbles, flag atlas, materials
packages/ui         Theme tokens and shadcn-style primitives
assets/flags        Generated 512×288 flag PNGs and LICENSES.txt (public-domain sources)
scripts             probes, benchmarks, disk check, country/flag generation and validation
tests/e2e           Playwright dashboard, simulation, flags, designer and WebGL tests
storage             Runtime data (database, traces, renders, exports); git-ignored
```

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
- Deliberate deviations from the docs, to review: `svg-country-flags` was chosen over a fixed
  4:3 `flag-icons` set so native aspects stay correct; glass is approximated with clearcoat
  rather than transmission (docs/08 only permits transmission after measuring the 100-marble
  case); atlas slots follow catalog order in the lab and `seedIndex` order in races.
- Not included yet: race rules/templates, track building, cameras, obstacles beyond the demo
  arena, video capture, thumbnails and YouTube. `ffprobe.exe` is still missing next to
  `ffmpeg.exe`; install it before Phase 7.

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
  30 FPS with physics step p95 of 0.7–1.7 ms. Without `--use-angle=d3d11`, headless Chromium
  falls back to SwiftShader on this machine.
- Deliberate deviations from the docs, to review: internal packages build as ESM (Node 22 and
  all consumers support it) rather than the CommonJS mix in `docs/03`; antialiasing uses the
  browser default MSAA via `antialias: true` for Medium/High rather than the explicit FXAA /
  measured 2× choice in `docs/08` §8.2.1.
- Not included yet: race rules, cameras, obstacles beyond the demo arena, video capture,
  thumbnails and YouTube. `ffprobe.exe` is still missing next to `ffmpeg.exe`; install it
  before Phase 7.

See [`docs/06-installation.md`](docs/06-installation.md) for the full installation and
troubleshooting notes.

# marble-studio
