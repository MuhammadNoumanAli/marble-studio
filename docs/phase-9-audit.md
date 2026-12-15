# Phase 9 Final Independent Audit — Thumbnail Studio

Audit date: 2026-12-15

Scope: Phase 9 (Thumbnail Studio) implementation on `main` at baseline commit `5f32016`
(`docs(phase9): record thumbnail studio, schema and status`), including all five Phase 9 commits:
`cf3c538`, `3c38643`, `213a581`, `7632dc4`, `5f32016`.

Method: independent code review, schema/API/database inspection, running the full quality gates,
Playwright end-to-end and visual QA runs, and independent inspection of exported PNG/JPEG bytes
with `sharp`. The previous completion report was not trusted; every claim below was re-verified
against the working tree and runtime behavior.

Status values used: **PASS**, **FAIL**, **NOT VERIFIED**, **NOT APPLICABLE**.

## 1. Git and Repository Status — PASS

- Baseline: `main` at `5f32016`, pushed to `origin/main`; no rebase, reset, or history rewrite
  was performed.
- Phase 9 commits present: `cf3c538 feat(thumbnails): add versioned thumbnail schema and bundled
  OFL fonts`, `3c38643 feat(api): persist thumbnail configs, exports and background assets`,
  `213a581 feat(web): add Canvas 2D Thumbnail Studio editor`, `7632dc4 test(e2e): cover thumbnail
  composition, export, drafts and trace stills`, `5f32016 docs(phase9): record thumbnail studio,
  schema and status`.
- Audit changes are limited to Phase 9 files and documentation:
  - `apps/api/src/modules/thumbnails/thumbnails.service.ts`
  - `apps/web/src/features/thumbnails/thumbnail-model.ts` and `.test.ts`
  - `apps/web/src/features/thumbnails/thumbnail-renderer.ts`
  - `apps/web/src/features/thumbnails/thumbnail-stage.tsx`
  - `apps/web/src/features/thumbnails/thumbnail-studio-page.tsx`
  - `apps/web/src/features/thumbnails/thumbnail-text-fit.ts` and `.test.ts` (new)
  - `packages/shared-types/src/schemas/thumbnail.ts` and `.test.ts`
  - `assets/fonts/LICENSES.txt`
  - `tests/e2e/thumbnails.spec.ts`
  - `README.md`
  - `docs/phase-9-audit.md` (this report)
- No unrelated module or feature was modified. `apps/api/.env` was not read into commits or
  staged, and `docs/american-physics-arena/` remains untracked and was never staged. A temporary
  Playwright visual QA spec (`tests/e2e/zz-audit-visual.spec.ts`) was used for evidence capture
  and deleted before the final quality gates and commit. `storage/audit-screenshots/` is
  gitignored evidence only.
- The user's Vite dev server on port 5173 was not touched; E2E uses ports 4400/5273.

## 2. Shared Thumbnail Schema (`ThumbnailConfigV1`) — PASS

Verified in `packages/shared-types/src/schemas/thumbnail.ts` and
`packages/shared-types/src/schemas/thumbnail.test.ts` (13 tests):

- Versioned `version: 1` config, strict canvas `1280×720` (width/height literals), strict root
  and strict nested layer/draft objects (unknown properties rejected at every level).
- Eight discriminated layer types: `background`, `image`, `flag`, `marble`, `obstacle`, `text`,
  `shape`, `winner`; all type-specific properties bounded (coordinates, opacity, rotation,
  colours, font keys, alignments, glow/shadow blur/offsets, winner badge, obstacle kinds, marble
  patterns, flag shapes, etc.).
- Limits exported as constants `THUMBNAIL_MAX_LAYERS = 80` and `THUMBNAIL_MAX_GUIDES = 24`;
  80 layers/24 guides parse, 81/25 fail.
- Duplicate layer IDs were rejected; duplicate guide IDs were not and are now rejected via
  `superRefine` with a regression test.
- Deterministic `canonicalize` / `canonicalHash`: identical semantic configs hash identically,
  differing values change the hash (SHA-256).
- `createDefaultThumbnailConfig` yields exactly eight layers with stable IDs (`bg-base`,
  `accent-bar`, `obstacle-bumper`, `winner-badge`, `title`, `subtitle`, `flag-winner`,
  `marble-winner`).
- Same schema package is imported by both web and API; API validates on create/update and now
  also schema-validates stored config JSON when parsing persisted records.
- Tests cover valid defaults, malformed JSON, missing/unknown properties, bounds, glow/shadow
  strictness, 80/81 layer boundary, 24/25 guide boundary, duplicate IDs, and hash determinism.

## 3. Fonts and Licensing — PASS

- Bundled under `assets/fonts/`: Bebas Neue (400), Archivo Black (400), Inter variable
  (100–900), each with its `OFL.txt`; `manifest.json` matches `THUMBNAIL_FONTS` entries
  (id/family/weight/style/file). A schema test verifies manifest↔constant consistency, TTF
  binary magic (`00 01 00 00`), presence of full SIL Open Font License 1.1 text in each OFL
  file, and `LICENSES.txt` wording.
- Loading (`ensureThumbnailFontsLoaded` in `thumbnail-renderer.ts`) registers each face with the
  `FontFace` JavaScript API and awaits `face.load()` plus `document.fonts.ready` before any
  Canvas drawing or export. On failure it resets the cached promise, throws an explicit
  `Thumbnail fonts could not be loaded: …` error, and the studio shows the error instead of
  silently using system fonts; export is blocked (verified in browser: blocked font requests
  produced the explicit error in both the editor banner and export banner, `fontsLoaded: false`,
  saved record `exportFormat: null`).
- Font failure evidence: `storage/audit-screenshots/08-font-failure.png`,
  `09-font-failure-export.png`, `evidence-font-failure.json`.
- Documentation accuracy fixed: `assets/fonts/LICENSES.txt` no longer claims a non-existent
  "server-side font identity check", and README statements about font loading, API header
  inspection, draft flushing, export flow, and test counts were corrected.
- Observation (non-blocking): copyright years in the TTF name tables and the OFL header lines
  differ for Bebas Neue (TTF 2019 vs OFL 2010) and Inter (TTF 2016 vs OFL 2020). Both are OFL 1.1
  distributions with full license text; this is a documentation hygiene note, not a licensing
  failure.

## 4. API and Persistence — PASS

Endpoints verified in `apps/api/src/modules/thumbnails/`:

- `GET/POST /api/projects/:projectId/thumbnails`, `GET/PATCH/DELETE /api/thumbnails/:id`,
  `POST /api/thumbnails/:id/export`, `GET /api/thumbnails/:id/file`,
  `POST /api/projects/:projectId/thumbnails/assets`, plus media serving via `GET /api/media/:id`.
- Ownership/existence: routes are project-scoped or verify the thumbnail's project relation and
  return 404 for foreign/missing resources; project deletion cascades thumbnail rows.
- Create/update validate with the shared strict schema, compute canonical SHA-256 hash, expose
  `configVersion`/`configHash`, and clear stale export metadata with 409 when exporting against a
  mismatched hash. Update only clears export metadata when the hash actually changes.
- Export validates base64 data, inspects actual bytes (PNG signature + IHDR, JPEG SOF header)
  rather than trusting MIME, rejects format mismatch, non-exact 1280×720 dimensions, oversized
  payloads, and writes `storage/thumbnails/<id>.<png|jpg>`; records format, bytes, SHA-256
  checksum and timestamp. Path guards keep reads/writes/deletes inside the thumbnails directory;
  IDs are validated cuid-like schema IDs so traversal is not reachable.
- Download streams the stored file with checksum in `X-Thumbnail-Checksum` (and ETag),
  CORS-exposed; file deletion is consistent with record deletion and only removes files under
  `storage/thumbnails/`.
- Background asset upload validates PNG/JPEG base64, byte size, image header/dimensions (8192 px
  cap), creates a `MediaAsset` of type `THUMBNAIL_BG` and cleans up the database row if storage
  fails; trace-still metadata (`source`, `raceId`, `runId`, `tick`) is schema-validated.
- Migration `20261215100000_phase9_thumbnail_studio` adds `configVersion`, `configHash`,
  `exportFormat`, `exportBytes`, `exportChecksum`, `exportedAt`; Prisma schema matches.
- Fix applied during audit: stored config parsing (`parseConfig`) validated JSON syntax only; it
  now runs the parsed value through `ThumbnailConfigV1Schema` and reports invalid stored configs
  with field detail.
- API integration tests pass, covering CRUD, canonical hash, stale-hash 409, malformed/wrong-size
  image rejection, checksum download, cleanup, and asset upload/serving.

## 5. Editor (`/projects/:projectId/thumbnails`) — PASS

Verified by code inspection, E2E workflows 1–2, and visual QA screenshots:

- Canvas 2D stage + overlay: drag/resize handles, snapping guides (vertical/horizontal, toggle
  visibility, clear), pointer hit-testing, arrow-key nudging 1 px (10 px with Shift), 60-step
  undo/redo, lock (blocks move/resize/nudge), visibility (hidden layers omitted from preview and
  export).
- All eight layer types can be added with schema defaults; inspector edits text, colours,
  typography presets, effects, geometry, country/flag/marble/winner/obstacle/shape/image fields.
- Empty composition renders the canvas background (`#102030` test case) and exports a valid
  uniform 1280×720 PNG.
- Maximum layers: model `addLayer`/`duplicateLayer` now refuse a 81st layer and surface the error
  banner (`A thumbnail may contain at most 80 layers`); guide creation enforces 24. 80-layer
  composition exports successfully (~5.0 s observed, 423,546 bytes).
- Missing/deleted background image asset: renderer draws a non-uniform labelled placeholder
  (`layer.alt || "Image unavailable"`) instead of crashing; export succeeds.
- Trace-still panel: lists completed runs, renders the stored trace preview scene, rejects runs
  with missing race/track/project ownership/snapshots via explicit errors, and adds a 1280×720
  JPEG capture as an image layer.
- Resize/zoom: fit, 25–100% zoom stops; fixed stage centering so a canvas wider than its column
  (e.g. 50% zoom = 640 px) stays aligned to the left/top scroll start and is fully reachable by
  scrolling instead of clipping unreachable content on both sides.
- Export with unsaved changes: export persists the current config first (creating/updating the
  record), then renders at 1280×720, uploads for server validation/storage, and downloads the
  rendered blob; stale saved state cannot diverge from the validated config.
- Font load delay: preview/export await font loading; on failure an explicit error appears and
  export stops without writing a corrupt record.
- Text rendering fix: wrapped text now shrinks its font size within the layer box instead of
  overflowing (default long project name headline no longer overlaps subtitle/flag/winner;
  regeneration verified visually).

## 6. Draft Recovery — PASS

- Key `marble:thumbnail-draft:${projectId}:${thumbnailId ?? "new"}`; 250 ms debounced autosave
  while dirty; explicit "Saved locally" indicator.
- Fixed lost pending edits on navigation/unmount/record switch: a synchronous snapshot is
  maintained in `useLayoutEffect` and flushed on unmount, `beforeunload` (before the warning),
  saved-record open, and new-record start. E2E regression stubs `setTimeout` to 60 s, edits, and
  confirms the draft is already in localStorage before navigating away, then restores it.
- Restore shows explicit notice and discard control; discard only removes the current draft key;
  drafts are validated against the current `projectId`; corrupt/unparseable drafts are removed
  from storage and ignored instead of breaking the editor (E2E regression verifies a `{not-json`
  draft is cleared on reload with no restore notice).
- Restored drafts survive SPA navigation and reload; `beforeunload` prompts when dirty; saved
  thumbnails reload configs identically (E2E verifies layer properties and identical re-export
  checksum).
- Limitation: localStorage quota/write failures are not surfaced to the user (silent catch);
  acceptable for local-first drafts, noted below.

## 7. Independent Export Integrity — PASS

Independent browser exports (production API on 4400, web build, real Chromium) and byte-level
checks with `sharp` (`storage/audit-screenshots/evidence.json`):

| Export | Format & size | Bytes | SHA-256 / notes |
| --- | --- | --- | --- |
| Baseline default 8 layers PNG | PNG 1280×720 | 629,723 | `de69831d1904801c0865ee80d10f8c80419e48b04dc890c06a6683ff41e2fa66`, 2713 ms observed |
| Hidden accent-bar PNG | PNG 1280×720 | 682,755 | `9204a2743bbfbfd6964efea4ed92690335425f41b698c59e04735b8195a579da` |
| Baseline JPEG | JPEG 1280×720 | 114,436 | `1a3b710c7e35e0ff83c7663ca9f38481facb40a7ee3e9434b850ab70e283863e` |
| Empty composition PNG | PNG 1280×720 | 16,390 | entropy 0.0, uniform RGB `[16,32,48]` |
| Missing-asset PNG | PNG 1280×720 | 21,963 | non-uniform placeholder rendering |
| 80-layer composition PNG | PNG 1280×720 | 423,546 | `a035b59bf61b04362592be1c14f5a22982b4cd4f994a1aafc5976b23b3268887`, 5022 ms observed |

- Hidden-layer verification: baseline vs hidden PNG differ in 387,204 channel values (max diff
  241); accent bar pixel `[245,158,11]` becomes background `[7,13,29]`, proving hidden layers are
  excluded from export.
- Signature and dimensions independently confirmed with `sharp` (`png`/`jpeg` at 1280×720).
- E2E workflow 1 confirms SHA-256/checksum consistency across the API record, response
  `X-Thumbnail-Checksum` header, stored file, and browser-downloaded bytes; reload and re-export
  produces an identical PNG checksum and byte count (except the audit visual timestamped project
  name in this evidence run, which was re-rendered with the text-fit fix).
- Fonts reported `loaded` for Bebas Neue 400, Archivo Black 400, Inter 100–900 before rendering.
- 80-layer notice: `Exported PNG exactly 1280×720 · 413.6 KB · SHA-256 a035b59bf61b0436…`.
- Preview vs export share the same renderer (`drawThumbnail`) and fonts are awaited, so reload
  consistency holds.

## 8. Security and Performance Review — PASS

Confirmed issues (all fixed during audit):

- Editor allowed adding/duplicating layers beyond the schema's 80-layer cap until save failed.
- Duplicate guide IDs were accepted by the schema.
- Persisted config parsing validated JSON syntax but not the thumbnail schema.
- LICENSES.txt contained a false security/process claim (documentation accuracy).

No confirmed exploitable security vulnerability was found in the Phase 9 scope. Verified controls:
strict schemas reject unknown fields, IDs are constrained and path joins stay under
`storage/thumbnails/`, base64 payload sizes and image dimensions are bounded, image bytes are
inspected by signature/header rather than MIME, CORS exposes only the checksum header, React
escapes all text inputs, canvas text is painted rather than injected as HTML, and localStorage
draft JSON is schema-validated on restore.

Theoretical/defense-in-depth observations (not fixed; see limitations): header-only image
validation does not fully decode or check CRC/trailing bytes; the app is local-first with no
authentication on ID routes; uploaded assets up to 8192×8192 can consume large browser memory on
decode; `raceId`/`runId` upload metadata is ID-validated but not cross-checked against the owning
project; an image layer referencing a non-existent/non-project asset renders a placeholder rather
than being rejected at save.

Performance: no fabricated benchmarks. Measured in this environment at 1280×720 in Chromium:
empty export ~0.7–1.2 s; default composition ~2.0–4.4 s; 80-layer composition ~5.0 s including
save/upload/validation/checksum; JPEG encoding is faster/smaller than PNG. Canvas rendering is
synchronous per export and acceptable for a single-thumbnail workflow. The 2 MB PNG warning is
shown when the rendered PNG exceeds the documented soft budget.

## 9. Visual QA — PASS

Evidence captured in gitignored `storage/audit-screenshots/` (temporary spec deleted before final
gates):

- `01-default-full.png`: default 8-layer studio, text fits within the headline box after fix.
- `02-default-canvas.png`: 1280×720 stage render.
- `03-title-inspector.png`: headline selection with full typography/effect inspector.
- `04-guides-zoom50.png`: guides visible at 50% zoom; canvas now left-aligned and scrollable
  from its true left edge after the safe-centering fix.
- `05-empty-composition.png`, `export-empty.png`: uniform background canvas/export.
- `06-missing-asset.png`, `export-missing-asset.png`: labelled missing-image placeholder.
- `07-max-80-layers.png`: 80 layers present, 81st blocked with error banner.
- `08-font-failure.png`, `09-font-failure-export.png`: explicit font-load failure and blocked
  export with no rendered record.
- `export-baseline.png`, `export-hidden.png`, `export.jpg`, `export-80-layers.png`: exported
  images inspected visually and with `sharp`.

Two visual defects found and fixed during audit (text overflow and zoom clipping, §11 D8–D9);
regenerated screenshots/exports confirm both fixes.

## 10. Quality Gates (actual exit codes)

Final runs after all fixes and after removing the temporary visual spec:

| Command | Exit code | Result |
| --- | --- | --- |
| `pnpm typecheck` | 0 | All workspace projects typecheck |
| `pnpm lint` | 0 | ESLint clean |
| `pnpm format:check` | 0 | `All matched files use Prettier code style!` |
| `pnpm build` | 0 | Shared packages, API and web Vite production build succeed (only third-party Rollup zod warnings) |
| `pnpm test` | 0 | **34 test files passed, 311 tests passed** |
| `pnpm test:e2e` | 0 | **13 Playwright tests passed (6.4 m)** |

Exit codes were captured from the commands themselves (`$?` immediately after each command, logs
redirected to files), not from piped `tail` output. `assets/fonts/LICENSES.txt` is not parsed by
Prettier but is matched by the check cleanly. Direct Vitest runs need
`pnpm --filter @marble-studio/shared-types build` first because web tests import the built
package; the root gates do this automatically.

## 11. Defects Found and Fixes Applied

1. **Draft edits lost during autosave debounce on navigation/unmount/record switch**
   - Defect: pending edits within 250 ms of navigation could be dropped because localStorage only
     persisted from a passive effect timer that never fired before the component left.
   - Files: `apps/web/src/features/thumbnails/thumbnail-studio-page.tsx`,
     `tests/e2e/thumbnails.spec.ts`.
   - Fix: synchronous snapshot ref updated in `useLayoutEffect`, `flushDraftSnapshot()` invoked
     on unmount, `beforeunload`, open saved record, and new record.
   - Regression: E2E workflow 2 with stubbed long timeout verifies draft is present before SPA
     navigation and restored on return.
2. **Draft cross-project restore and corrupt draft cleanup**
   - Defect: a stored draft was restored without confirming it belonged to the current project,
     and corrupt drafts were left in localStorage.
   - Files: `thumbnail-studio-page.tsx`, `tests/e2e/thumbnails.spec.ts`.
   - Fix: validate `draft.projectId === projectId`; remove invalid/corrupt raw drafts.
   - Regression: E2E corrupt-draft reload test (9 layers restored, no notice, key removed).
3. **Duplicate guide IDs accepted by shared schema**
   - Files: `packages/shared-types/src/schemas/thumbnail.ts`,
     `thumbnail.test.ts`.
   - Fix: `superRefine` rejects duplicate guide IDs alongside duplicate layer IDs.
   - Regression: schema unit test.
4. **Editor allowed >80 layers until save**
   - Files: `apps/web/src/features/thumbnails/thumbnail-model.ts`,
     `thumbnail-model.test.ts`, `thumbnail-studio-page.tsx`.
   - Fix: `addLayer`/`duplicateLayer` enforce `THUMBNAIL_MAX_LAYERS`, `addGuide` enforces
     `THUMBNAIL_MAX_GUIDES`; duplicate button catches the error and shows `actionError`.
   - Regression: model tests 79→duplicate→80 valid and both add paths throw at 80; visual 80/81
     check.
5. **Stored config parse did not schema-validate**
   - Files: `apps/api/src/modules/thumbnails/thumbnails.service.ts`.
   - Fix: `parseConfig` runs `ThumbnailConfigV1Schema.safeParse` and reports invalid persistent
     configs with issue paths.
6. **Inaccurate licensing/README claims**
   - Files: `assets/fonts/LICENSES.txt`, `README.md`.
   - Fix: removed false server-side font identity claim; corrected font loading, header
     inspection, draft flushing, export flow and stale test counts (33/297 → 34/311).
7. **Missing boundary/font-manifest tests**
   - Files: `packages/shared-types/src/schemas/thumbnail.test.ts`,
     `apps/web/src/features/thumbnails/thumbnail-model.test.ts`.
   - Fix: added 80/81, 24/25, duplicate IDs, default-layer IDs, all-type parse, manifest/TTF/OFL
     consistency tests.
8. **Long text overflowed its layer box and overlapped other layers**
   - Defect: `drawTextLayer` wrapped text only by width and never reduced font size to fit layer
     height; default headline with a long project name overlapped subtitle/flag/winner.
   - Files: `apps/web/src/features/thumbnails/thumbnail-renderer.ts`,
     new `apps/web/src/features/thumbnails/thumbnail-text-fit.ts` and `.test.ts`.
   - Fix: `fitWrappedTextBlock` iteratively reduces font size (minimum 8 px) until lines fit
     within layer height, re-wrapping at each candidate size; fitting text keeps its configured
     size unchanged.
   - Regression: 6 unit tests for no-op fit, exact boundary, multi-step shrink, re-wrap, minimum
     size and no-growth; visual export/screenshot re-checked.
9. **Canvas clipped unreachably at wider zoom levels**
   - Defect: stage used `items-center justify-center` with `overflow-auto`, so a 50%-zoom canvas
     wider than the column overflowed on both sides and its left edge could not be scrolled to.
   - File: `apps/web/src/features/thumbnails/thumbnail-stage.tsx`.
   - Fix: safe centering via `m-auto` on the canvas wrapper, which centers when space is
     available and falls back to start alignment when overflowing so all content is scrollable.
   - Verification: `04-guides-zoom50.png` re-captured and inspected; E2E zoom workflow passes.

## 12. Remaining Limitations and Deferred Items

- **Image validation is header-only**: PNG signature/IHDR and JPEG SOF parsing validates format
  and exact 1280×720 dimensions but does not fully decode the image, verify CRC, or reject
  trailing/truncated data. Meets the Phase 9 signature-inspection requirement; full decode
  hardening is a recommended future improvement.
- **Non-atomic export file/DB write**: the export file is written before the database update; a
  DB failure after file write can leave an orphaned file or stale metadata/file mismatch (cleanup
  paths cover the common failures and tests pass). A future improvement is write-temp/transaction
  or compensating delete.
- **Project deletion file cleanup**: DB rows cascade on project delete, but thumbnail/export and
  media files for that project are not removed from disk.
- **Local-first trust model**: no authentication/authorization on API routes; ID routes assume the
  local user. Upload metadata (`raceId`, `runId`) is validated as IDs but not verified to belong
  to the project; image layer `assetId` is not required to exist in the project (editor shows a
  placeholder). These are pre-existing local-first architecture constraints, not Phase 9 release
  blockers.
- **Resource limits**: background assets up to 8192×8192 are allowed by the API and could use
  significant browser memory when decoded; localStorage quota failure is silently ignored.
- **Font failure UX**: after a font load failure the error banner remains until retry/reload;
  the loader promise resets so a retry can succeed.
- **OFL copyright-year discrepancy** noted in §3.
- Phase 10 (YouTube OAuth/upload/remote thumbnail setting) remains deferred and was not started;
  Phase 9 exports/stores thumbnails locally only.

## 13. Final Acceptance Recommendation

All required Phase 9 functionality is implemented, independently verified, and covered by passing
schema, API, unit, E2E, visual, and byte-level export checks. Confirmed defects found during this
audit were fixed with regression tests, and no blocking defect remains. The remaining items are
documented hardening/scope limitations rather than release blockers.

**ACCEPTED WITH LIMITATIONS**
