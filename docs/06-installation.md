# 6. Installation and Startup

Nothing in this document has been executed yet. These are the commands Phase 1 will run
after approval. Commands are written for PowerShell in `D:\wamp64\www\marble-studio`.

## 6.1 One-time environment preparation

### 1. Install pnpm (corepack is broken on this machine)

The Node 22.12.0 installation ships corepack 0.29.4, whose bundled signing keys are outdated:

```
corepack pnpm --version
# Error: Cannot find matching keyid: {...}
```

Install pnpm directly instead (the nvm-managed Node directory is user-writable, so no admin
shell is required):

```powershell
npm install -g pnpm@12.29.0
pnpm --version    # expect 12.29.0
```

If `pnpm` is still not found, check `npm prefix -g` and add its directory to `PATH`.

### 2. Confirm FFmpeg and FFprobe

Already verified on 2026-12-12:

```
ffmpeg -version        # 8.0.1-essentials_build-www.gyan.dev
where.exe ffmpeg       # C:\Windows\System32\ffmpeg.exe
where.exe ffprobe      # expected alongside
ffmpeg -hide_banner -encoders | findstr /I "h264_qsv h264_mf libx264"
```

The worker uses `FFMPEG_PATH` / `FFPROBE_PATH` from `.env` and falls back to `PATH` lookup.

### 3. Free disk space

D: currently has 26 GB free. Before Phase 7 (render worker), keep at least 8 GB free for a
job. Phase 1 adds `scripts/check-disk.ts` and a dashboard storage panel; the worker enforces
the limit before claiming a job.

## 6.2 Repository setup (Phase 1)

```powershell
cd D:\wamp64\www\marble-studio

# after the workspace files exist
pnpm install

# Playwright's Chromium only (not Firefox/WebKit)
pnpm exec playwright install chromium

# create local env files from the documented example
Copy-Item .env.example apps\api\.env
Copy-Item .env.example apps\render-worker\.env
# fill DATABASE_URL, STORAGE_ROOT, FFMPEG_PATH, WORKER_API_TOKEN, TOKEN_ENCRYPTION_KEY

# database
pnpm db:generate
pnpm db:migrate
```

Root scripts will wrap these exact operations:

| Script | Action |
| --- | --- |
| `pnpm dev` | Build/watch packages, start web (5173) and API (4000) |
| `pnpm dev:worker` | Start render worker (4100) with `tsx watch` |
| `pnpm build` | Topological package build, then web/API/worker |
| `pnpm test` | Vitest unit/integration suite |
| `pnpm test:e2e` | Playwright app tests |
| `pnpm db:generate` / `pnpm db:migrate` | Prisma client / migrations |
| `pnpm probe:ffmpeg` | Encoder detection report |
| `pnpm bench:sim` | 10/20/50/100 marble benchmark |
| `pnpm smoke:render` | 5-second 720p render smoke test |
| `pnpm check:disk` | Free-space report |

## 6.3 Environment variables

`.env.example` (values shown for this machine):

```dotenv
# API
NODE_ENV=development
API_HOST=127.0.0.1
API_PORT=4000
WEB_ORIGIN=http://localhost:5173
DATABASE_URL=file:D:/wamp64/www/marble-studio/storage/db/marble.db
STORAGE_ROOT=D:/wamp64/www/marble-studio/storage
LOG_LEVEL=info

# Worker
WORKER_PORT=4100
WORKER_API_URL=http://127.0.0.1:4000
WORKER_API_TOKEN=replace-with-32-byte-random-hex
FFMPEG_PATH=C:\Windows\System32\ffmpeg.exe
FFPROBE_PATH=C:\Windows\System32\ffprobe.exe
FFMPEG_ENCODER=auto            # auto | qsv | mf | libx264
RENDER_MIN_FREE_GB=8
RENDER_MAX_ATTEMPTS=3

# Security
TOKEN_ENCRYPTION_KEY=base64-encoded-32-bytes

# YouTube (configured in Phase 10)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://127.0.0.1:4000/api/youtube/oauth/callback
```

Generate secrets with Node:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

`.env` files are git-ignored. `TOKEN_ENCRYPTION_KEY` never reaches the browser, and the web app
only receives `VITE_API_URL=http://127.0.0.1:4000`.

## 6.4 Ports and processes

| Process | Port | Binding |
| --- | --- | --- |
| Web (Vite dev) | 5173 | localhost |
| API (Nest + Socket.IO) | 4000 | 127.0.0.1 |
| Render worker control/frame WebSocket | 4100 | 127.0.0.1 |
| Playwright Chromium | ephemeral | loopback render page only |

The dashboard stays responsive during renders because capture and encoding happen in the
worker and in a separate Chromium process.

## 6.5 First run checklist

1. `pnpm install` completes; lockfile is created; no peer warnings for React/Three.
2. `pnpm exec tsc -v` → `Version 6.0.3`.
3. `pnpm db:migrate` creates `storage/db/marble.db` with all tables.
4. `pnpm dev` serves the dashboard; `GET http://127.0.0.1:4000/api/health` returns `ok`.
5. Dashboard numbers come from empty database tables (all zero), not mocks.
6. `pnpm probe:ffmpeg` chooses an encoder; on this hardware expect `h264_qsv` or `h264_mf`
   hardware support, with `libx264` as fallback.
7. `pnpm test` passes; `pnpm test:e2e` opens the dashboard.

## 6.6 Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Cannot find matching keyid` from corepack | Outdated corepack signing keys | `npm install -g pnpm@12.29.0` |
| `pnpm: command not found` after install | npm global prefix not on PATH | Add `npm prefix -g` to PATH |
| `better-sqlite3` fails to build | No prebuilt binary for this Node/OS | Install Visual Studio Build Tools, or switch to `@prisma/adapter-libsql` + `@libsql/client` |
| Prisma error about `DATABASE_URL` | Prisma 7 does not auto-load `.env` | Keep `import "dotenv/config"` in `prisma.config.ts`; check absolute path uses forward slashes |
| Playwright download stalls | Network/proxy | Retry; set `PLAYWRIGHT_DOWNLOAD_HOST` if a mirror is required |
| Headless page renders black | WebGL fallback/SwiftShader issue | Launch with `--use-angle=d3d11 --ignore-gpu-blocklist`; confirm in Phase 2 benchmark |
| `h264_qsv` init fails | Missing Intel oneVPL runtime or GPU contention | Set `FFMPEG_ENCODER=libx264`; keep QSV as an optimization |
| Render aborts with disk message | Free space below threshold | Clean `storage/renders` temp folders; free space; lower preset |
| Long render throttles | 15 W U-series CPU thermal limit | Render in shorter sessions; use hardware encoder; monitor temperature |

Do not add antivirus exclusions or change system settings without explicit approval; they are
optional performance measures, not requirements.
