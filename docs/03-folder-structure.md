# 3. Folder Structure

The repository follows the monorepo layout required by the brief. No existing outside project
is referenced or copied.

```
marble-studio/
├─ .npmrc                     save-exact=true, engine-strict=true
├─ .nvmrc                     22.12.0
├─ .gitignore
├─ .env.example               documented variables (no secrets)
├─ package.json               private root, scripts, packageManager
├─ pnpm-workspace.yaml
├─ tsconfig.base.json         strict compiler options shared by all packages
├─ eslint.config.mjs          ESLint 9 flat config
├─ README.md                  quick start (filled in Phase 1)
├─ docs/                      this architecture package, later benchmark logs
│
├─ apps/
│  ├─ web/                    React SPA + headless render entry (Vite)
│  │  ├─ index.html
│  │  ├─ render.html          second Vite entry used by Playwright
│  │  ├─ vite.config.ts       two entries, Tailwind plugin, alias @/
│  │  ├─ tsconfig.json
│  │  └─ src/
│  │     ├─ main.tsx
│  │     ├─ app/              providers, router, error boundary, shell
│  │     ├─ routes/           route components (thin)
│  │     ├─ features/
│  │     │  ├─ dashboard/
│  │     │  ├─ projects/
│  │     │  ├─ designer/
│  │     │  ├─ track-builder/
│  │     │  ├─ cameras/
│  │     │  ├─ production/    render jobs, presets, job monitor
│  │     │  ├─ thumbnails/
│  │     │  ├─ youtube/
│  │     │  └─ settings/
│  │     ├─ engine/           live simulation loop, telemetry bridge
│  │     ├─ render/           render runtime: trace player, capture client
│  │     ├─ stores/           Zustand stores (config, UI, telemetry)
│  │     ├─ lib/              api client, socket client, formatters
│  │     └─ styles/           Tailwind entry, theme tokens
│  │
│  ├─ api/                    NestJS REST + Socket.IO gateway
│  │  ├─ nest-cli.json
│  │  ├─ prisma.config.ts     Prisma 7 config (schema path, datasource URL)
│  │  ├─ tsconfig.json
│  │  ├─ prisma/
│  │  │  ├─ schema.prisma
│  │  │  └─ migrations/
│  │  └─ src/
│  │     ├─ main.ts           binds 127.0.0.1:4000
│  │     ├─ app.module.ts
│  │     ├─ generated/prisma/ generated client (git-ignored)
│  │     ├─ prisma/           PrismaService + adapter bootstrap
│  │     ├─ common/           guards, filters, tokens, path safety
│  │     ├─ modules/
│  │     │  ├─ health/
│  │     │  ├─ dashboard/
│  │     │  ├─ projects/
│  │     │  ├─ races/
│  │     │  ├─ tracks/
│  │     │  ├─ obstacles/
│  │     │  ├─ simulations/
│  │     │  ├─ render-jobs/
│  │     │  ├─ media-assets/
│  │     │  ├─ thumbnails/
│  │     │  ├─ youtube/
│  │     │  ├─ settings/
│  │     │  ├─ internal/      worker claim/heartbeat/status
│  │     │  └─ realtime/      Socket.IO gateway
│  │     └─ integrations/     ffmpeg probe, google oauth/upload
│  │
│  └─ render-worker/          Node orchestrator (Playwright + FFmpeg)
│     ├─ tsconfig.json
│     └─ src/
│        ├─ main.ts           loop: claim → prepare → render → mux → complete
│        ├─ config.ts
│        ├─ queue/            claim, heartbeat, retry, stale recovery
│        ├─ browser/          launch flags, page driver, crash handling
│        ├─ capture/          WebSocket frame server, WebCodecs/JPEG assembly
│        ├─ media/            ffmpeg args, encoder probe, audio graph, ffprobe
│        ├─ trace/            trace + events reader and validation
│        ├─ progress/         throttled progress reporting
│        └─ cleanup.ts
│
├─ packages/
│  ├─ shared-types/           zod schemas, types, enums, country catalog,
│  │                          config migrations, canonical hashing
│  ├─ simulation-core/        PRNG, fixed-step loop, snapshots, trace writer
│  ├─ physics-engine/         Rapier world, colliders, stepping, extraction
│  ├─ three-engine/           renderer, scene, track meshes, marbles, materials
│  ├─ race-engine/            modes, countdown, elimination, rounds, results
│  ├─ obstacle-library/       registry of obstacle definitions (data + motion)
│  ├─ camera-system/          rigs, keyframes, interpolation, aspect presets
│  ├─ video-engine/           browser compositor/capture + node mux helpers
│  ├─ audio-engine/           cue mapping, preview mixer, FFmpeg mix graph
│  └─ ui/                     shadcn components, layout, theme, form controls
│
├─ assets/
│  ├─ flags/                  <iso2>.png textures + LICENSES.txt
│  ├─ models/                 user GLB imports (COL_ colliders)
│  ├─ environments/           HDRI/skyboxes/backdrops
│  ├─ audio/music/            licensed tracks + license records
│  ├─ audio/sfx/              generated/CC0 effects
│  ├─ textures/               surfaces, particles, overlays
│  └─ fonts/                  OFL fonts + licenses
│
├─ storage/                   runtime data; git-ignored except .gitkeep
│  ├─ db/marble.db
│  ├─ projects/<projectId>/
│  │  ├─ runs/<runId>.mst
│  │  └─ runs/<runId>.events.jsonl
│  ├─ renders/<jobId>/        logs, mixed audio, temp chunks
│  ├─ thumbnails/<thumbId>.png
│  └─ exports/<raceSlug>/<jobId>.mp4
│
├─ scripts/
│  ├─ gen-flags.ts            rasterize flag SVGs to 512×288 PNG
│  ├─ probe-ffmpeg.ts         detect QSV/MF/x264 capability
│  ├─ check-disk.ts           pre-flight free-space guard
│  ├─ benchmark-sim.ts        10/20/50/100 marble benchmark
│  ├─ smoke-render.ts         5 s 720p render smoke test
│  └─ seed-demo.ts            demo project for development only
│
└─ tests/
   ├─ e2e/                    Playwright app + render tests
   └─ fixtures/               small GLB, trace, config fixtures
```

## 3.1 Build strategy for internal packages

Internal packages are TypeScript libraries consumed by Node (API/worker) and the browser (Vite).
To avoid fragile cross-root compilation in the Nest build:

- Each package compiles with `tsc` to its own `dist/` and exposes `main`/`types` (and, except
  `shared-types`, an `exports` map with an `import` condition).
- The primary strategy is **ESM + `.d.ts`**. `simulation-core`, `physics-engine`,
  `three-engine` and `ui` carry `"type": "module"` and compile with `NodeNext` (Node-facing) or
  `ESNext`/`Bundler` (browser-only) resolution.
- `shared-types` is the one CommonJS output today: its `package.json` has no `"type": "module"`
  and its tsconfig uses `module: Node16`. The ESM API imports it through Node's CJS interop and
  Vite bundles it for the web app. Converting it to ESM is a cleanup item, not an API change.
- When `video-engine` is added it will expose two ESM entry points, `video-engine/browser` and
  `video-engine/node`, built by two tsconfig passes.
- `apps/web` and `apps/render-worker` are bundled/run by Vite and `tsx`; `apps/api` uses the
  Nest CLI (tsc) with NodeNext ESM output and imports package `dist` output.
- Root scripts build in dependency order with pnpm's topological `pnpm -r build`.
- Dev mode runs `tsc -w` for packages and Vite/Nest watch for apps. Package changes trigger a
  page reload rather than React Fast Refresh; acceptable for this codebase size.

`tsconfig.base.json` enables `strict`, `noUncheckedIndexedAccess`,
`noImplicitOverride`, `noFallthroughCasesInSwitch`, `forceConsistentCasingInFileNames` and
`skipLibCheck`. `exactOptionalPropertyTypes` stays off initially because several framework
types (React props, Playwright options) use optional properties loosely; it can be enabled
package-by-package later.

## 3.2 Storage rules

- The database stores relative paths only, never blobs. Every file path is resolved under
  `storage/` and validated to prevent traversal.
- `storage/` is git-ignored; only `.gitkeep` files are tracked. Backups copy `storage/db` and
  `storage/projects` (traces) plus `storage/exports` if desired.
- Temp render directories (`storage/renders/<jobId>/`) are deleted on success, failure and
  cancellation. Final MP4s live in `storage/exports/` until the user deletes them.
- File names use safe slugs plus IDs (`<race-slug>-<jobId>.mp4`); user input is never used as
  a raw path.
- A pre-flight check requires at least 8 GB free before starting a job; per-frame checks abort
  cleanly if free space falls below 2 GB.

## 3.3 Naming conventions

| Kind | Convention | Example |
| --- | --- | --- |
| Packages | `@marble-studio/<kebab>` | `@marble-studio/race-engine` |
| Files | kebab-case | `render-job.service.ts` |
| React components | PascalCase files under feature folders | `RaceDesignerPage.tsx` |
| Hooks | `use-<name>.ts` | `use-render-jobs.ts` |
| Zod schemas | `<Thing>Schema`, type `<Thing>` | `RaceConfigV1Schema` |
| DB models | PascalCase singular | `RenderJob` |
| DB tables | mapped snake_case | `render_jobs` |
| Config versions | `*V1`, migration `migrateV1ToV2` | `TrackConfigV1` |
| Trace files | `<runId>.mst`, `<runId>.events.jsonl` | `run_abc123.mst` |
| Env vars | `SCREAMING_SNAKE_CASE` | `FFMPEG_PATH` |

## 3.4 Generated and ignored files

Git-ignored: `node_modules/`, `dist/`, `storage/` (except `.gitkeep`), `.env`, `*.log`,
`*.tsbuildinfo`, `apps/api/src/generated/prisma/`, `playwright-report/`,
`test-results/`, `assets/flags/generated/` if generated at setup, and OS files.

Tracked: source, configs, migrations, pnpm lockfile, docs, license files, small fixtures.
Large media (music, models, videos) is added deliberately with its license record, never by
bulk copy.

## 3.5 Tests location

- Unit tests live next to source (`*.test.ts`) and run with Vitest.
- API integration tests use a temporary SQLite file and live in `apps/api/test/`.
- End-to-end tests live in `tests/e2e/` and use Playwright against the running web + API.
- Render smoke tests use a tiny fixture trace and a 5-second clip; they are opt-in scripts,
  not part of the fast unit suite.
