# Marble Studio — Architecture Package

Status: **Phase 0 — architecture complete, awaiting Phase 1 approval**

Date: 2026-12-12

This folder contains the eight deliverables requested before any application code is written:
final architecture, pinned package versions, folder structure, database schema, module
responsibilities, installation commands, development roadmap and hardware strategy.

No application code, dependencies or generated assets have been created yet. The repository
currently contains only `.git` (no commits, no remote) and this `docs/` folder.

## Environment audit

| Item | Result | Notes |
| --- | --- | --- |
| Project directory | `D:\wamp64\www\marble-studio` exists | Empty except `.git` |
| Git | 2.40.0.windows.1 | Branch `master`, zero commits, **no remote configured** |
| Node.js | v22.12.0 | Satisfies Vite 7/8 and Prisma 7 engines |
| npm | 10.9.0 | Used only to bootstrap pnpm |
| pnpm | **not installed** | `corepack pnpm` fails: bundled corepack 0.29.4 has outdated signing keys (`Cannot find matching keyid`) |
| FFmpeg | 8.0.1 (gyan.dev essentials) at `C:\Windows\System32\ffmpeg.exe` | Includes `libx264`, `h264_qsv`, `h264_mf` |
| CPU | Intel Core i5-6300U, 2 cores / 4 threads | Skylake-U, 15 W class, thermal throttling expected |
| RAM | 15.9 GB usable | Enough for one browser + API + one render job |
| GPU | Intel HD Graphics 520, 1 GB reported | Shared memory; WebGL via ANGLE, slow CPU fallback likely |
| Disk (D:) | 26 GB free of 80 GB | **Hard constraint** for renders and Playwright browser |

### Environment risks to handle in Phase 1

1. Install pnpm directly: `npm install -g pnpm@12.29.0`. The Node-bundled corepack is broken
   on this machine, so do not rely on `corepack enable` or `pnpm` via corepack.
2. Only 26 GB free on D:. Playwright Chromium, node_modules and temporary render frames will
   consume several GB. Phase 1 adds a disk-space guard and cleanup policy (see
   `08-performance.md`).
3. Headless WebGL quality on Intel HD 520 is unproven. Phase 2 includes a mandatory
   headless-render benchmark before the Phase 7 render worker is built.

## Stack decisions (evidence-based)

| Decision | Choice | Why |
| --- | --- | --- |
| Package manager | pnpm 12.29.0 workspace | Current stable; `workspace:` protocol; corepack on this Node is broken |
| TypeScript | 6.0.3 | NestJS CLI 12.6.3 bundles `typescript@~6.0.2`; TypeScript 7 (native) is latest but unproven with Nest decorator metadata, Prisma and Vitest |
| Vite | 7.3.8 + `@vitejs/plugin-react` 5.2.0 | Vite 8.4.2 is current but its React plugin requires Rolldown/oxc peer packages; Vite 7 is the proven combination with Tailwind 4 and shadcn. Re-evaluate after Phase 1 |
| React | 19.3.1 | Current stable; required by shadcn ecosystem |
| Tailwind / shadcn | 4.3.5 / shadcn CLI 4.24.1 | shadcn supports Tailwind v4 via `@tailwindcss/vite` |
| Three.js | 0.187.0 | Current stable |
| Physics | `@dimforge/rapier3d-compat` 0.21.0 | WASM, single-threaded build, works in browser and Node for trace generation |
| API | NestJS 12.6.3 | Current major supported by Node 22 |
| ORM | Prisma 7.10.1 + `@prisma/adapter-better-sqlite3` 7.10.1 | Prisma 7 removed the Rust engine; SQLite now requires a driver adapter. Prisma 8 is still an RC (`8.0.0-rc.43`), so it is excluded |
| Rendering | Playwright 1.66.0 + system FFmpeg | Matches the brief; no AI video |
| Realtime | Socket.IO 4.8.4 | Job/simulation progress to the dashboard |
| State | Zustand 5.1.0 | UI/config state only; simulation state stays outside React |

Full version table and rationale: `02-versions.md`.

## Architectural decisions that shape the build

1. **Trace-first rendering.** Physics runs once, headless, and records a binary trace
   (per-frame marble transforms + race events). The render worker replays the trace without
   physics. This removes cross-process determinism risk from video output and makes every
   render exactly reproducible from a saved artifact.
2. **Versioned JSON configuration.** `RaceConfigV1`, `TrackConfigV1` etc. are Zod-validated,
   hashed and stored with the race. SQLite keeps them as text (enums and native JSON are not
   relied on); PostgreSQL migration is a documented later step.
3. **SQLite job queue.** No Redis. Atomic status transitions plus heartbeats in the database,
   one concurrent render job on this hardware.
4. **Streamed frame capture.** WebCodecs H.264 in the render page → binary WebSocket → FFmpeg
   remux. JPEG frame streaming is the fallback. Long-form video is never buffered in RAM.
5. **Local-first security.** API binds to `127.0.0.1`; render jobs use single-use tokens;
   YouTube tokens are encrypted server-side; every upload requires explicit approval.

## Documents

| # | File | Contents |
| --- | --- | --- |
| 1 | [01-architecture.md](01-architecture.md) | System architecture, runtime flows, package boundaries, API/WS contracts, failure handling, ADRs |
| 2 | [02-versions.md](02-versions.md) | Exact package versions, compatibility notes, upgrade policy |
| 3 | [03-folder-structure.md](03-folder-structure.md) | Monorepo tree, storage layout, naming and generated-file rules |
| 4 | [04-database-schema.md](04-database-schema.md) | Complete Prisma schema, relationships, JSON versioning, migration policy |
| 5 | [05-module-responsibilities.md](05-module-responsibilities.md) | Modules A–N mapped to routes, packages and acceptance criteria |
| 6 | [06-installation.md](06-installation.md) | Environment preparation, install commands, env vars, dev commands, troubleshooting |
| 7 | [07-roadmap.md](07-roadmap.md) | Phases 1–11 with scope, exit criteria, verification and approval gates |
| 8 | [08-performance.md](08-performance.md) | Hardware budgets, quality presets, benchmark plan, storage math, mitigation |

## Next step

Review this package. Phase 1 (foundation, monorepo, database, dashboard) starts only after
explicit approval. No code will be generated before that.
