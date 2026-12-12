# Marble Studio

Local-first marble racing simulation and YouTube production studio. Phase 1 delivers the
monorepo foundation, the SQLite database, a NestJS API with dashboard aggregates and project
CRUD, and a React dashboard shell.

The architecture package lives in [`docs/`](docs/). Phase 1 scope is
[`docs/07-roadmap.md`](docs/07-roadmap.md) Phase 1.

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
| `pnpm check:disk`   | Report free space against `RENDER_MIN_FREE_GB`                                 |

Ports: web 5173, API 4000 (`/api` prefix), render worker 4100 in Phase 7. The E2E suite starts
its own API and web servers on 4400/5273 against `storage/db/marble-e2e.db`, so it can run
while `pnpm dev` is active and never touches the development database.

## Layout

```
apps/web            React 19 + Vite 7 SPA (dashboard, projects, phase stubs)
apps/api            NestJS 12 (ESM) REST API + Socket.IO gateway + Prisma 7
packages/shared-types  Zod schemas, enums, canonical JSON/hash
packages/ui         Theme tokens and shadcn-style primitives
scripts             probe-ffmpeg, check-disk
tests/e2e           Playwright dashboard/project test
storage             Runtime data (database, traces, renders, exports); git-ignored
```

## Phase 1 status

- Dashboard counts come from SQL aggregates and a real storage scan; empty tables render zeros.
- Project create/rename/delete works through the UI and API, with integration tests.
- The generated Prisma client is ESM because NestJS 12 packages are ESM-only; the API
  `package.json` sets `"type": "module"` and relative imports carry `.js` extensions.
- Not included yet: Three.js, physics, race execution, video rendering, thumbnails, YouTube.
- Known environment gap: `ffprobe.exe` is missing next to `ffmpeg.exe` on this machine.
  `pnpm probe:ffmpeg` warns about it; install the full FFmpeg build before Phase 7.

See [`docs/06-installation.md`](docs/06-installation.md) for the full installation and
troubleshooting notes.
