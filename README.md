# Marble Studio

Local-first marble racing simulation and YouTube production studio. Phase 1 delivered the
monorepo foundation, the SQLite database, a NestJS API with dashboard aggregates and project
CRUD, and a React dashboard shell. Phase 2 adds the fixed-step simulation loop, deterministic
Rapier physics, the Three.js viewport, GPU diagnostics and the first benchmark log.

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

| Command             | Action                                                                         |
| ------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`          | Build packages, then watch packages and serve web (5173) + API (4000)          |
| `pnpm build`        | Topological build of packages and apps                                         |
| `pnpm typecheck`    | `tsc --noEmit` in every workspace                                              |
| `pnpm lint`         | ESLint 9 flat config                                                           |
| `pnpm format:check` | Prettier check                                                                 |
| `pnpm test`         | Package build, Prisma generate, API build, Vitest unit + API integration tests |
| `pnpm test:e2e`     | Rebuild the isolated E2E database, then run Playwright on ports 4400/5273      |
| `pnpm db:generate`  | Regenerate the Prisma client (ESM)                                             |
| `pnpm db:migrate`   | Apply committed migrations                                                     |
| `pnpm db:seed`      | Upsert built-in obstacle definitions                                           |
| `pnpm probe:ffmpeg` | Report available H.264 encoders and ffprobe availability                       |
| `pnpm probe:webgl`  | Run the headless/headed WebGL diagnostic matrix and append docs/benchmarks.md  |
| `pnpm bench:sim`    | Benchmark 10/20/50/100 marbles at 720p30 and append docs/benchmarks.md         |
| `pnpm check:disk`   | Report free space against `RENDER_MIN_FREE_GB`                                 |

Ports: web 5173, API 4000 (`/api` prefix), render worker 4100 in Phase 7. The E2E suite starts
its own API and web servers on 4400/5273 against `storage/db/marble-e2e.db`, so it can run
while `pnpm dev` is active and never touches the development database.

## Layout

```
apps/web            React 19 + Vite 7 SPA; /simulation lab, bench.html diagnostic entry
apps/api            NestJS 12 (ESM) REST API + Socket.IO gateway + Prisma 7
packages/shared-types    Zod schemas, enums, canonical JSON/hash, arena descriptor
packages/simulation-core Seeded sfc32 PRNG, fixed 1/60 s clock, snapshots, checksum
packages/physics-engine  Rapier 0.21 world, demo arena, deterministic marble bodies
packages/three-engine    WebGL2 renderer, quality presets, instanced marbles, diagnostics
packages/ui         Theme tokens and shadcn-style primitives
scripts             probe-ffmpeg, probe-webgl, benchmark-sim, check-disk
tests/e2e           Playwright dashboard, simulation and WebGL diagnostic tests
storage             Runtime data (database, traces, renders, exports); git-ignored
```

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
