# 2. Package Versions

All versions were queried from the public npm registry and official docs on **2026-12-12**.
The installed machine is Windows, Node v22.12.0, npm 10.9.0. Packages will be pinned exactly
in `package.json` (`.npmrc` with `save-exact=true`); `pnpm-lock.yaml` is committed and is the
build source of truth.

## 2.1 Runtime tools

| Tool | Version | Source | Notes |
| --- | --- | --- | --- |
| Node.js | 22.12.0 | installed | Lower bound for Prisma 7 (`^20.19 || ^22.12 || >=24`) and Vite 7 (`^20.19 || >=22.12`) |
| pnpm | 12.29.0 | npm | Current stable. **Not installed yet**; corepack bundled with Node is broken |
| Git | 2.40.0.windows.1 | installed | Windows build |
| FFmpeg | 8.0.1 essentials (gyan.dev) | installed | `C:\Windows\System32\ffmpeg.exe`; has `libx264`, `h264_qsv`, `h264_mf`, `aac` |
| Chromium (Playwright) | 1.66.0 download | to install | Only Chromium is installed, not the full browser set |

## 2.2 Web application

| Package | Version | Purpose |
| --- | --- | --- |
| react | 19.3.1 | UI |
| react-dom | 19.3.1 | UI |
| react-router-dom | 7.18.7 | SPA routing (library mode) |
| zustand | 5.1.0 | UI/config/telemetry state |
| three | 0.187.0 | 3D rendering |
| @types/three | 0.187.0 | Types matching Three |
| @dimforge/rapier3d-compat | 0.21.0 | Physics (WASM) |
| socket.io-client | 4.8.4 | Progress events |
| lucide-react | 1.91.0 | Icons |
| class-variance-authority | 0.7.1 | shadcn variants |
| tailwind-merge | 3.7.3 | Class merging |
| tailwindcss | 4.3.5 | Styling |
| @tailwindcss/vite | 4.3.5 | Tailwind v4 Vite plugin |
| vite | 7.3.8 | Dev/build |
| @vitejs/plugin-react | 5.2.0 | React fast refresh (Babel) |

shadcn is not a runtime dependency; components are generated into `packages/ui` with the CLI:

```
pnpm dlx shadcn@4.24.1 init
pnpm dlx shadcn@4.24.1 add button card dialog table ...
```

**Why Vite 7 and not 8.4.2 (current latest):** Vite 8 moved to Rolldown and
`@vitejs/plugin-react` 6.3.1 declares peer requirements on `oxc-transform-react`,
`@rolldown/plugin-babel` and `babel-plugin-react-compiler`. That combination is young and adds
build complexity for no runtime benefit in Phase 1. Vite 7.3.8 + plugin-react 5.2.0 is the
proven stack for React 19 + Tailwind 4 + shadcn. Re-evaluate Vite 8 after Phase 1 exit.

**Why React Router 7 in library mode:** the app is a Vite SPA talking to a Nest API. Framework
mode (loaders/SSR) would duplicate the API and complicate the render page entry.

## 2.3 Backend API

| Package | Version | Purpose |
| --- | --- | --- |
| @nestjs/core | 12.6.3 | API framework |
| @nestjs/common | 12.6.3 | Decorators, pipes |
| @nestjs/platform-express | 12.6.3 | HTTP adapter |
| @nestjs/websockets | 12.6.3 | Gateways |
| @nestjs/platform-socket.io | 12.6.3 | Socket.IO adapter |
| @nestjs/config | 12.1.1 | Env/config |
| @nestjs/testing | 12.6.3 | Integration tests |
| @nestjs/cli | 12.0.15 | Build/dev tooling |
| socket.io | 4.8.4 | Progress gateway |
| prisma | 7.10.1 | Migrations/CLI |
| @prisma/client | 7.10.1 | Generated client |
| @prisma/adapter-better-sqlite3 | 7.10.1 | SQLite driver adapter (required by Prisma 7) |
| better-sqlite3 | 13.2.0 | Native SQLite driver |
| @types/better-sqlite3 | 9.6.0 | Types |
| zod | 4.6.7 | Request/config validation |
| dotenv | 17.x | Required because Prisma 7 does not auto-load `.env` (resolve at install) |
| rxjs | ~7.8 | Nest peer dependency (resolve at install) |
| reflect-metadata | ^0.2.2 | Decorator metadata |
| @types/node | 22.x | Node types (resolve at install) |

Prisma 8 (`8.0.0-rc.43`) is a release candidate and is **not** used. Prisma 7 removed the
Rust query engine; the `prisma-client` generator requires an explicit `output` and a driver
adapter. The repo uses `provider = "prisma-client"`, `moduleFormat = "esm"`, `runtime =
"nodejs"`: NestJS 12 runs as ESM (`"type": "module"`, `module`/`moduleResolution` = `nodenext`)
and the generated client uses `.js` import specifiers (see `04-database-schema.md`).

All workspace packages except `shared-types` emit ESM (`"type": "module"` with `NodeNext` or
`ESNext` output). `shared-types` still compiles to CommonJS (`module: Node16`); the ESM API
imports it through Node's CJS interop and Vite bundles it for the web app. See
`03-folder-structure.md` §3.1.

**Native-module risk:** `better-sqlite3` needs a Node 22 prebuild. If the prebuild is missing
and no MSVC build tools exist, fall back to `@prisma/adapter-libsql` + `@libsql/client`
(prebuilt N-API) without changing the schema. This is a Phase 1 checklist item.

## 2.4 Simulation, rendering, media and tests

| Package | Version | Purpose |
| --- | --- | --- |
| playwright | 1.66.0 | Chromium automation and frame capture |
| @playwright/test | 1.66.0 | E2E tests |
| (none — built-in `fetch`) | Node 22 | YouTube Data API v3 + OAuth REST client with endpoint overrides |
| vitest | 5.1.2 | Unit/integration tests |
| supertest | 7.x | HTTP assertion helper (resolve at install) |
| tsx | 4.x | Run the render worker from TS in dev (resolve at install) |

No JavaScript video library (no `mp4-muxer`, no `fluent-ffmpeg`) is required: WebCodecs produces
Annex-B H.264 and FFmpeg handles remux, audio mixing and encoding. No Konva/React-Konva: the
thumbnail editor uses a small in-house Canvas 2D layer engine to keep dependencies and bundle
size low.

## 2.5 Tooling (dev-only)

| Tool | Version | Purpose |
| --- | --- | --- |
| typescript | 6.0.3 | Language/compiler |
| @types/node | 22.x | Node types |
| eslint | 9.x | Flat-config lint (resolve at install) |
| typescript-eslint | 8.x | TS rules |
| prettier | 3.x | Formatting |

**TypeScript choice:** the npm `latest` tag is TypeScript 7.0.2 (native Go compiler), with
6.0.3 as the bridge release. NestJS CLI 12.0.15 itself depends on `typescript@~6.0.2`, so
6.0.3 is the compatible choice for `emitDecoratorMetadata` and Nest DI. TypeScript 7 will be
evaluated in Phase 11 with a full build/test run; it is not adopted now.

## 2.6 Assets and licenses (to be bundled later)

| Asset | Source | License / requirement |
| --- | --- | --- |
| Country names and regions | `countries-list` 3.4.1 | MIT; drives catalog generation (names, regions, aliases) |
| Country flags | `svg-country-flags` 1.2.10 | Public-domain SVGs; `sharp` 0.35.6 rasterizes them to 512×288 PNGs in `assets/flags`, preserving the native aspect |
| Music | YouTube Audio Library or original/commissioned tracks | Per-track license recorded in `MediaAsset.license`; never bundled without rights |
| Sound effects | Generated procedurally (WebAudio/FFmpeg) or CC0 sources | Recorded per asset |
| Fonts | Inter, Bebas Neue or similar | SIL Open Font License; license files kept in `assets/fonts` |
| Models | User-made Blender exports | GLB, Y-up, metric scale, `COL_` collider naming |

No copyrighted music is committed to the repository. The audio manager blocks assets whose
license field is empty.

## 2.7 Version policy

- Exact versions in `package.json`; no caret/tilde for runtime dependencies.
- One upgrade commit per dependency group, with tests and a benchmark entry.
- `pnpm-lock.yaml` committed; `pnpm install --frozen-lockfile` in scripts that verify builds.
- Node is pinned via `engines` (`>=22.12.0 <25`) and `.nvmrc` (`22.12.0`).
- `packageManager: "pnpm@12.29.0"` in the root `package.json`.
- Major upgrades (Vite, React, Nest, Prisma) require a dedicated phase note and approval.

## 2.8 Install-time verification

After `pnpm install`, Phase 1 must verify:

1. `node -v`, `pnpm -v`, `ffmpeg -version` (already known, re-check in CI script).
2. `pnpm exec tsc -v` reports 6.0.3.
3. Prisma migration runs against SQLite and the generated ESM client imports from the API build.
4. `ffmpeg -hide_banner -encoders` lists `h264_qsv` and `libx264`; the worker logs the chosen
   encoder at startup.
5. Playwright Chromium launches; `chrome://gpu`-equivalent diagnostics are captured in Phase 2.
