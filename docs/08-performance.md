# 8. Hardware and Optimization Strategy

Status: revised 2026-12-12. This section is **normative** for performance-related behavior.
It supersedes earlier performance notes and the compact trace sketch in Section 1.6 where they
differ. No value in this section is a benchmark result. Measured values belong in
`docs/benchmarks.md`, each with date, commit, hardware state and versions.

How to read the numbers: "must/never" statements are fixed requirements; the block in 8.15 lists
configurable defaults; "target", "budget" and "gate" values are planning limits to be proven in
Phases 2, 7 and 8; size and timing tables are arithmetic from the stated layout. None of these is
a measurement.

Target machine:

| Component | Value |
| --- | --- |
| CPU | Intel Core i5-6300U, 2 cores / 4 threads, 15 W |
| GPU | Intel HD Graphics 520 (Gen9, 24 EUs, shared system memory) |
| RAM | 15.9 GB usable |
| Disk | ~26 GB free on D: |
| OS | Windows |
| Runtime | Node.js 22.12.0, FFmpeg 8.0.1, Playwright 1.66.0 (Chromium) |

Planning consequences: the CPU is the likely bottleneck for physics, compositing and encoding;
the GPU is weak and shares system memory; sustained clocks are limited by a 15 W package. The
application must therefore be designed for graceful degradation and honest reporting, not for
maximum settings.

## 8.0 Correctness invariants

Correctness takes precedence over render speed. The following are hard requirements, enforced in
code review and tests:

| Invariant | Enforcement |
| --- | --- |
| Participants are never removed, reordered or hidden to speed up a job | Participant list is immutable during a run; renderer iterates the trace's participant table |
| Race results never depend on export settings | Race engine consumes the simulation trace only; resolution/FPS are post-simulation parameters |
| Physics never changes to make an export faster | Fixed `1/60 s` step, fixed construction order, pinned Rapier version; export FPS only samples/interpolates the trace |
| Export frames are never silently dropped | Every output frame index is expected exactly once; a gap fails the job or the segment |
| Resolution and FPS are never silently reduced | Presets are explicit; a downgrade requires user selection or an explicit, logged warning |
| Hardware acceleration is never claimed without a test | Encoder/GPU names are recorded only after a functional test and diagnostics |
| Preview quality adaptation never changes simulation state | Adaptive controller touches pixel ratio, shadows, particles, AA and render FPS only |
| A corrupt or mismatched trace is never rendered | Header, checksum, tick monotonicity and quaternion sanity are validated before frame 0 |
| A completed trace is immutable | Readers open it read-only; size, mtime and checksum are recorded; any change forces re-verification and failure on mismatch |
| Output timing derives only from tick/index arithmetic | Video PTS is `round(index × 1e6 / fps)`; no wall-clock timestamps, no delta accumulation, identical after a checkpoint resume |
| Render work never blocks the dashboard | Capture and encoding run in the worker and a separate Chromium process; API remains responsive |

If a correctness invariant and a performance target conflict, the invariant wins and the target is
reported as unmet.

## 8.1 Performance budgets

### 8.1.1 Preview

Initial baseline is **1280×720 at 30 FPS**. 1080p30 is offered only after Phase 2 measurement;
**1080p60 is experimental** and may be disabled on this machine. No preview mode promises
1080p60.

Per-frame budgets are p95 targets, not averages. "Render" excludes physics. "Overlay + JS"
covers HUD compositing, React telemetry updates outside the loop and the capture client.

| Preset | Resolution | FPS | Frame p95 | Physics p95 | Render p95 | Overlay + JS p95 |
| --- | --- | --- | --- | --- | --- | --- |
| Low (baseline) | 1280×720 | 30 | 33.3 ms | ≤ 6 ms | ≤ 18 ms | ≤ 6 ms |
| Medium | 1600×900 | 30 | 33.3 ms | ≤ 6 ms | ≤ 21 ms | ≤ 5 ms |
| High | 1920×1080 | 30 | 33.3 ms | ≤ 6 ms | ≤ 23 ms | ≤ 4 ms |
| Experimental | 1920×1080 | 60 | 16.7 ms | ≤ 5 ms | no budget | no budget |

The experimental row is offered only for ≤ 20 marbles and only if Phase 2 measures p95 ≤ 16.7 ms.
Otherwise it is hidden with an explanation. It is never the default.

Physics step budget at 60 Hz (one step = 16.7 ms of simulation time):

| Marbles | Step p95 target | If exceeded |
| --- | --- | --- |
| 10 | ≤ 2 ms | Investigate scene/track complexity |
| 20 | ≤ 3 ms | Simplify obstacle colliders |
| 50 | ≤ 6 ms | Simplify colliders; reduce contact-event filtering cost |
| 100 | ≤ 9 ms | Preview runs slower than real time and says so; optional physics worker; never change `dt` |

If the physics step exceeds its budget, the preview loop does **not** skip simulation ticks to
catch up. It runs behind wall-clock time and displays "simulation slower than real time". This is
honest and keeps the simulation deterministic.

### 8.1.2 Render throughput gates

Offline rendering does not need real-time speed. The gates below define the minimum sustained
throughput for a preset to be offered normally. They are acceptance gates for Phase 7, not
predictions.

| Preset | Output | Minimum sustained throughput | Gate arithmetic for a 60 s clip |
| --- | --- | --- | --- |
| Draft | 1280×720 @ 30 | ≥ 8 output fps (≤ 125 ms/frame) | 1,800 frames → ≤ 3.75 min compute |
| Standard | 1920×1080 @ 30 | ≥ 3 output fps (≤ 333 ms/frame) | 1,800 frames → ≤ 10 min compute |
| Final | 1920×1080 @ 60 | ≥ 2 output fps (≤ 500 ms/frame), experimental | 3,600 frames → ≤ 30 min compute |

The right column is gate arithmetic, not an ETA promise. The UI reports a rolling-average ETA
(8.6.6). If a preset fails its gate, the response is a documented preset change or an explicit
warning, never a silent downgrade.

## 8.2 Quality presets and adaptive preview

### 8.2.1 Presets

| Setting | Low | Medium | High | Experimental |
| --- | --- | --- | --- | --- |
| Preview resolution | 1280×720 | 1600×900 | 1920×1080 | 1920×1080 |
| Target FPS | 30 | 30 | 30 | 60 |
| Device pixel ratio cap | 1.0 | 1.0 | 1.0 | 1.0 |
| Antialiasing | off | FXAA | MSAA 2×, only if measured | MSAA 2×, only if measured |
| Marble segments | 16×12 | 24×18 | 32×24 | 32×24 |
| Shadows | blob decals | 1024 map, ≤ 20 casters | 2048 map, ≤ 10 casters | 2048 map, ≤ 10 casters |
| Post effects | none | vignette | optional bloom | optional bloom |
| Particles | off | reduced | on | on |
| Obstacle meshes | simplified | standard | standard | standard |

Render presets are separate from preview presets. A render preset sets resolution, FPS, bitrate and
encoder quality only; it never changes simulation behavior.

### 8.2.2 Adaptive preview controller

The preview may adapt to hold its frame budget. Adaptation is visible, bounded and reversible.

| Step | Change | Applied when |
| --- | --- | --- |
| 1 | Device pixel ratio 1.0 → 0.85 → 0.75 | Frame p95 over budget for 2 s |
| 2 | Shadow map 2048 → 1024 → blob decals | Still over budget after step 1 |
| 3 | Particles reduced → off | Still over budget |
| 4 | Antialiasing off | Still over budget |
| 5 | Render FPS cap 60 → 30 (only if the preset requested 60) | Still over budget |

Rules:

- At most one step every 2 s; recovery requires 5 s below 70% of budget.
- Adaptation never changes participant count, track geometry, physics step, seed or trace.
- A persistent HUD badge reports the active state, for example
  "Adaptive quality: 720p / 30 FPS (reduced from 1080p60)".
- Adaptation can be disabled in Settings; when disabled, the HUD shows over-budget frames instead.
- Render jobs never adapt. A render job uses exactly the preset stored on the job.

## 8.3 GPU and rendering optimizations

### 8.3.1 Flag texture atlas

Source assets are 512×288 PNG flags (Section 2.6). The atlas is a render-time structure:

| Property | Value |
| --- | --- |
| Cell size | 256×144 (16:9 cell, 2 px transparent gutter) |
| Grid | 8×8 = 64 slots per atlas |
| Atlas size | 2048×1152 RGBA ≈ 9.0 MiB, ≈ 12 MiB with mipmaps |
| Atlases for 100 countries | 2 (64 + 36 used slots) |
| Atlases for the full 250-country catalog | 4 (64 + 64 + 64 + 58 used slots) |
| Max countries per atlas | 64, hard limit |

The atlas is non-power-of-two (2048×1152), so mipmapped sampling requires WebGL2. The render
page requires WebGL2 and checks `MAX_TEXTURE_SIZE ≥ 2048`; a WebGL1-only context fails with an
actionable message instead of silently dropping mipmaps. Instanced marbles and per-instance UV
rects are WebGL2 features in the render design.

Each flag is fitted with "contain" semantics inside its cell, preserving its original aspect
ratio. Countries whose flag is not 16:9 (for example Switzerland, Nepal, Qatar) get transparent
bars; the flag itself is never stretched. A 2 px gutter and clamped UVs prevent mip bleeding
between cells.

The catalog carries each flag's native width/height ratio (`aspect`), measured from the source
SVG viewBox during generation. In the current 250-country catalog the range is 0.82 (Nepal) to
2.545 (Qatar), with Switzerland and Vatican City at 1:1. Atlas planning, the UV content box and
the sphere band all use that stored aspect rather than re-measuring the rasterized PNG.

Per marble render metadata, computed once at scene build and never stored in race results:

```
{ slot, atlasIndex, uvRect: [u0, v0, u1, v1], aspectScale, secondaryColor }
```

`aspectScale` lets the marble shader compensate the flag's aspect on the sphere's visible band;
the remaining longitude uses the secondary color. The implementation was validated on the
Phase 3 Flag Lab texture-orientation grid.

Atlas assignment is deterministic and follows the caller's list order. The Flag Lab enumerates
the catalog order, so its 250 flags fill four atlases. A race sorts participants by `seedIndex`
and fills atlas 0, then at most atlas 1 for the 100-participant cap. Slot order is a
rendering concern only and cannot change race outcomes; it is not stored in the race config or
the trace.

### 8.3.2 Batching and draw calls

- One `InstancedMesh` per (atlas, material variant). With 2 atlases and 3 material presets the
  marble worst case is **6 draw calls**, plus 1 batch for flagless custom colors: **7**.
- Do not claim "the whole scene uses two draw calls". Track, environment, obstacles, shadows and
  overlays add calls. Measure with `renderer.info.render.calls` after every scene build and at
  benchmark time.
- Target budget: marble batches ≤ 7, total scene draw calls ≤ 60 for typical tracks, recorded in
  the HUD and benchmark log. Exceeding the target is a finding, not an automatic failure.
- Repeated obstacles share geometry and, where possible, are instanced. Static track geometry is
  merged per material with `BufferGeometryUtils.mergeGeometries`.
- Three.js frustum-culls an `InstancedMesh` as one object; per-instance culling is not assumed.
  For 100 marbles this is acceptable because they remain in view.
- Textures are uploaded once at scene init, use `SRGBColorSpace`, mipmaps and anisotropy
  ≤ 4, and are disposed on teardown.

### 8.3.3 Shadows and materials

- Above 20 participants: blob decals, no shadow-map casting from marbles.
- 11–20 participants: 1024 shadow map; ≤ 10 participants: 2048 only if measured within budget.
- Shadow maps do not update while paused; `renderer.shadowMap.autoUpdate` is managed explicitly.
- Marble materials use `MeshPhysicalMaterial` with clearcoat presets: glass (clearcoat 1.0,
  roughness 0.08), glossy (clearcoat 0.5, roughness 0.3) and matte (clearcoat 0, roughness 0.88).
  These presets are used at every participant count. Transmission is not used: it requires a
  backdrop and is materially more expensive, so it remains a measured option rather than the
  default. If 100-marble measurements show clearcoat as the bottleneck, the preset values are
  the tuning point.

### 8.3.4 Renderer settings

- `powerPreference: "high-performance"`, `antialias` per preset, DPR capped at 1.0.
- `outputColorSpace = SRGBColorSpace`; tone mapping per preset (ACESFilmic only if measured).
- No allocations inside the render loop: reuse vectors/quaternions, preallocate typed arrays,
  avoid per-frame closures, keep React out of the loop.
- Explicit `dispose()` for geometries, materials and textures on scene teardown.
- Overlay compositing: scene canvas and a 2D overlay canvas are composited once per frame into
  the capture canvas. DOM overlays are not captured. The compositing cost is measured separately
  and included in the "Overlay + JS" budget.

### 8.3.5 GPU diagnostics and software rendering detection

At page start and again at job start, the render page records:

```
webglVersion, gl.VENDOR, gl.RENDERER, unmasked vendor/renderer
  (WEBGL_debug_renderer_info, when exposed),
MAX_TEXTURE_SIZE, MAX_RENDERBUFFER_SIZE, MAX_TEXTURE_IMAGE_UNITS,
MAX_VERTEX_UNIFORM_VECTORS, MAX_SAMPLES, drawingBufferWidth/Height,
EXT_disjoint_timer_query_webgl2 availability, context-loss count
```

`MAX_TEXTURE_SIZE` below 2048, absence of WebGL2, or a missing 2D canvas fails `ready` with a
diagnostic; these are hard requirements, not performance preferences. A masked or missing
renderer string is recorded as `renderer: unavailable`, never guessed.

Software rendering is detected by matching the unmasked renderer string (case-insensitive)
against `swiftshader`, `llvmpipe`, `software`, `microsoft basic render`, `basic render driver`
and `gdi generic`. A string match alone is not proof of hardware acceleration and its absence is
not proof of software rendering. The page therefore also runs a fixed 120-frame diagnostic
scene at the job resolution and records p50/p95 frame time and effective FPS in the manifest.

Classification for UI and logs:

- **Hardware, verified**: non-software renderer string *and* diagnostic p95 within the preset's
  preview budget. For the 60 FPS experimental preset, which has no budget in 8.1.1, the 1080p30
  budget (33.3 ms) is the verification floor. Label includes the renderer string.
- **Unverified renderer**: string unavailable or masked but diagnostic throughput acceptable.
  Label "renderer unverified"; never "GPU-accelerated".
- **Software or severely slow**: software token present, or diagnostic p95 more than 4× budget.
  Label "software rendering (slow)", cap preview to Low, and warn before a render job. It may
  still render correctly, but it is never described as GPU-accelerated.

Browser flags, ANGLE/D3D11 selection and the renderer string are evidence, not verification.
Only the paired diagnostic result permits a hardware-acceleration claim, and the claim is limited
to "verified for this job on this machine".

GPU timer queries are optional. If the extension is unavailable, frame timing is measured with
`performance.now()` around the render call plus `requestAnimationFrame` deltas. Absence of a GPU
timer is reported, not hidden.

### 8.3.6 WebGL context loss and recovery

Headless Chromium on a shared-memory iGPU can lose the WebGL context (driver reset, TDR, OOM).

- `webglcontextlost` calls `preventDefault()`, stops capture at the current frame and discards
  the open segment, acked or not; that segment is re-rendered from its first frame.
- `webglcontextrestored` rebuilds the renderer, scene, atlases and materials from the trace at the
  discarded segment's first frame. Encoder state is rebuilt and the segment restarts from frame 0
  of that segment; previously completed segments are kept.
- At most `RENDER_MAX_CONTEXT_LOSSES = 2` recoveries per job. A third loss fails the job with
  `GPU_CONTEXT_LOST`, keeping segments and logs.
- A context loss is always recorded in the manifest and surfaced in the UI; it is not retried
  silently forever.
- Single GPU submissions are kept well below the Windows TDR limit (about 2 s); capture is
  frame-by-frame, so this is a design constraint rather than a timer.

### 8.3.7 Headless browser flags

Playwright launches Chromium with:

```
--use-angle=d3d11
--ignore-gpu-blocklist
--enable-gpu-rasterization
--disable-background-timer-throttling
--disable-renderer-backgrounding
--disable-backgrounding-occluded-windows
--force-device-scale-factor=1
```

- `--disable-gpu` is forbidden unless the user explicitly selects a software-rendering diagnostic
  mode, and that mode is labeled in the job.
- `--enable-gpu` is not a reliable switch and is not used. ANGLE/D3D11 plus the blocklist override
  is the tested path.
- Headless versus headed Chromium is a Phase 2 measurement. If GPU acceleration only works
  headed on this machine, the worker may run headed with an off-screen window position, but the
  choice and its measured cost must be documented.

## 8.4 Physics optimizations

- Rapier `@dimforge/rapier3d-compat` 0.21.0, single-threaded WASM, fixed `1/60 s` timestep.
- No variable substeps. Substepping is introduced only if tunneling is measured, and then it is a
  new `simulationVersion` with a new trace checksum.
- Deterministic construction order: participants by `seedIndex`, obstacles by track order.
- Ball colliders for marbles; cuboid/trimesh for tracks; simplified colliders for obstacles.
- CCD enabled for marbles only.
- Sleeping enabled. Kinematic obstacles wake nearby dynamic bodies through normal contacts.
- Contact events are filtered to race-relevant pairs (elimination zones, finish, marble–obstacle
  impacts used for audio). At 100 marbles, unfiltered event floods are not acceptable.
- Obstacles are kinematic in v1; no dynamic prop chains or ragdolls.
- If physics consistently exceeds budget at 100 marbles, the options are: simplify colliders,
  reduce event filtering cost, move physics to a Worker while keeping 60 Hz, or run preview slower
  than real time with a warning. Lowering the timestep, dropping marbles or changing gravity for a
  faster export is forbidden.
- Determinism check: 600 ticks with a fixed seed produce identical checksums across three runs.

## 8.5 Simulation trace format

The trace is the canonical artifact rendered to video. It is produced once by the simulation and
read by both the preview and the render page. The format below replaces the compact sketch in
Section 1.6.

### 8.5.1 Bundle

A simulation run produces:

```
storage/projects/<projectId>/runs/<runId>.mst          binary snapshots
storage/projects/<projectId>/runs/<runId>.events.jsonl race events, one JSON object per line
```

`SimulationRun.traceChecksum` stores the combined checksum (8.5.6). `traceBytes` stores the sum of
both files. `durationTicks = S·q`, and `frameCount` records the same simulation-tick count for
compatibility; neither is an output-video frame count, which is derived per job (8.5.9) and never
stored on the run.

### 8.5.2 Binary header

All integers little-endian. The file begins with a fixed 40-byte prefix, followed by UTF-8 JSON
metadata.

| Offset | Size | Field | Notes |
| --- | --- | --- | --- |
| 0 | 4 | magic | ASCII `MST1` |
| 4 | 2 | formatVersion | `1`; readers reject unknown values |
| 6 | 2 | flags | bit 0: velocity data present; bits 1–15 reserved, must be 0 |
| 8 | 2 | dtNum | `1` |
| 10 | 2 | dtDen | `60` |
| 12 | 2 | marbleCount | participants in the run |
| 14 | 2 | snapshotIntervalTicks | 1 = every tick; 2 = every second tick, etc. |
| 16 | 4 | snapshotCount | number of snapshot records |
| 20 | 4 | simulationVersionCode | numeric compatibility code |
| 24 | 8 | seed | unsigned 64-bit, stored as decimal in JSON and hex in the database |
| 32 | 4 | metadataBytes | length of the JSON metadata that follows |
| 36 | 4 | eventCount | number of event lines in the sidecar |
| 40 | — | metadata | UTF-8 JSON |
| 40 + metadataBytes | — | snapshots | see 8.5.4 |
| end − 32 | 32 | footer | SHA-256 of all preceding `.mst` bytes |

The exact `1/60` timestep is represented as numerator/denominator, not a rounded float. The
database's `fixedTimestep` float is display metadata only.

The 64-bit seed exceeds JavaScript's exact integer range. It is read with `BigInt`/`DataView`,
serialized as a decimal string in JSON, and stored as hex text in `SimulationRun.seed`; it is
never passed through `Number`.

### 8.5.3 Metadata JSON

```json
{
  "formatVersion": 1,
  "simulationVersion": "1.0.0",
  "simulationVersionCode": 10000,
  "raceId": "race_...",
  "runId": "run_...",
  "createdAt": "2026-12-12T18:00:00.000Z",
  "dt": "1/60",
  "snapshotIntervalTicks": 1,
  "positionUnits": "m",
  "rotation": "quat_xyzw",
  "engine": { "rapier": "0.21.0" },
  "participants": [
    { "slot": 0, "participantId": "part_...", "seedIndex": 0, "countryCode": "AU" }
  ]
}
```

Participant identifiers are explicit. The slot order is the frame order and is stable for the
life of the run. `simulationVersionCode` is a monotonic integer derived from the semantic version
(`1.0.0` → `10000`) used for fast compatibility checks; the string remains authoritative.

### 8.5.4 Snapshot records

Each snapshot is:

```
tick                 u32
marbleCount × [x, y, z, qx, qy, qz, qw]   float32, 28 bytes per marble
optional: marbleCount × [vx, vy, vz, wx, wy, wz]   float32, 24 bytes per marble
```

- Positions are meters in the world frame; rotations are normalized quaternions in XYZW order.
- `snapshotIntervalTicks` defaults to 1. Values above 1 reduce file size but require the renderer
  to interpolate; the choice is recorded and validated.
- Velocity data is opt-in (flags bit 0) and used only when a feature such as motion blur needs it.
  It is not written by default.
- `tick` must increase monotonically by exactly `snapshotIntervalTicks`.

### 8.5.5 Events

The sidecar is JSON Lines. The first line is a header record:

```json
{"formatVersion":1,"runId":"run_...","simulationVersion":"1.0.0"}
```

Subsequent lines:

```json
{"tick":1234,"type":"ELIMINATION","participantId":"part_...","data":{"reason":"fell"}}
```

Events are append-only, ordered by non-decreasing tick, and reference participant/obstacle IDs.
`eventCount` in the `.mst` header counts these event lines only, not the header line. Unknown
event types are preserved and ignored by renderers that do not understand them. Each line is a
single JSON object with a bounded length (reject lines above 4 KiB, which indicates corruption).

### 8.5.6 Checksum

`traceChecksum = sha256("MST-TRACE\0" || mstBytes || eventsBytes)`, computed while streaming both
files. The footer inside `.mst` covers only the `.mst` bytes. Both values are checked before
rendering; the combined value is what the database stores.

### 8.5.7 Size model

Let `N` = marbles, `S` = snapshot count, `V` = 1 if velocity is present, `E` = event count.

```
snapshotRecordBytes = 4 + N × (28 + 24 × V)
mstBytes            = 40 + metadataBytes + S × snapshotRecordBytes + 32
eventsBytes         ≈ E × 120 bytes (JSON Lines; measure actual)
```

Examples (these are arithmetic examples, not file-size promises):

| Scenario | Parameters | Result |
| --- | --- | --- |
| 10 min, 100 marbles, 60 Hz, interval 1, no velocity | S = 36,000 | 36,000 × 2,804 + 72 ≈ 100.9 MB (≈ 96.3 MiB); metadata ≈ 10 KB is additional |
| Same with velocity | record 5,204 B | ≈ 187.3 MB |
| Same, interval 2 | S = 18,000 | ≈ 50.5 MB |
| 10 min, 20 marbles | record 564 B | ≈ 20.3 MB |
| 60 min, 100 marbles | S = 216,000 | ≈ 605.7 MB |
| 2,000 events | E = 2,000 | ≈ 0.24 MB |

The earlier "101 MB" figure is therefore a single worked example, not a constant. The API
estimates storage before a run and rejects configs whose projected trace exceeds the configured
per-run cap or available disk.

### 8.5.8 Validation before rendering

The worker's streaming reader validates, in order, before any frame is rendered:

1. Magic, `formatVersion`, header length, reserved flag bits.
2. `simulationVersionCode` is supported by the renderer; otherwise fail with an actionable message.
3. `marbleCount` matches the metadata participant table and the expected participant count.
4. `metadataBytes` parses as JSON and participant slots are unique and contiguous.
5. Tick monotonicity and `snapshotCount` match the file length exactly.
6. All floats are finite; quaternion norms are within 1e-4 of 1.
7. Footer SHA-256 and combined checksum match the database; this is the worker's streaming
   check in 8.5.10, not a browser-side full-file hash.
8. Event lines are valid JSON with non-decreasing ticks and the count equals `eventCount`.

Any failure fails the job and the run, keeps the logs, and never renders a partial or guessed
trace. `SimulationRun.status` has no `CORRUPT` value in Section 4; the run is marked `FAILED` and
`errorMessage` carries the code (`TRACE_TRUNCATED`, `TRACE_CORRUPT`, ...). Adding a distinct enum
value would be a schema change and is listed in 8.16, not assumed here.

### 8.5.9 Simulation-to-video frame timing

Simulation time is authoritative. The trace stores ticks only; it has no FPS field and export
settings never feed back into simulation.

Let `q` = `snapshotIntervalTicks`, `S` = `snapshotCount`. Snapshot `k` represents tick `k·q` at
time `k·q/60` s. The trace covers `[0, T)` with `T = S·q/60` s.

Output frame `i` is sampled at the start of its display interval:

```
t_i  = i / fps                       (seconds)
τ_i  = 60 · i / fps                  (simulation ticks, exact rational)
F    = round(S·q·fps / 60)           (expected output frames)
```

Snapshot selection for `τ_i`:

- With `q = 1` and `fps ∈ {30, 60}`, `τ_i = 2i` or `i` is an integer; the snapshot is read
  directly and no interpolation occurs.
- With `q > 1` (or any non-integer `τ_i/q`), let `k0 = floor(τ_i/q)` and
  `α = τ_i/q − k0`. Clamp `k1 = min(k0+1, S−1)`. Positions use linear interpolation; rotations
  use shortest-arc slerp followed by normalization. The final frame holds the last snapshot.
- Interpolation is a rendering operation. It never writes back to the trace and never affects
  race outcomes.

Timing rules:

- Frame `i` covers `[i/fps, (i+1)/fps)`; the sample point is the interval start, with no
  half-frame offset.
- Container PTS is `round(i·1e6/fps)` microseconds and duration `round(1e6/fps)`. PTS is never
  derived from wall-clock time or from accumulated deltas.
- Expected duration is `F/fps`; the MP4 duration must match `T` within one output frame.
- An event at tick `e` occurs at `e/60` s. It is visible from output frame
  `min(floor(e·fps/60), F−1)` onward and its audio cue starts at sample
  `round(e/60·48000)`. Video overlays and the audio mix consume the same event-to-time table.
- The camera timeline is evaluated at `t_i` seconds, not at a frame counter, by the shared
  `camera-system` evaluator (`evaluateCamera`), so preview and render agree and a resume is
  exact. Marble anchors feed interpolated transforms at the same `t_i`.
- A 1080×1920 Shorts at 60 FPS uses identical timing math; portrait changes the canvas and
  camera aspect only, and the camera anchors are framed against the vertical projection.
- On resume from frame `f`, recompute `τ_f` from `f` and `fps`, seek to snapshot `floor(τ_f/q)`
  and optionally load one earlier snapshot for interpolation. No state is carried across the
  crash. The first resumed frame is verified to have PTS `round(f·1e6/fps)`.
- If `fps` is not 30 or 60 for a delivered preset, the job is rejected before rendering; there
  is no silent retiming.

### 8.5.10 Integrity verification, Range access and failure behavior

Trace files are immutable once `SimulationRun` is `COMPLETED`. The reader opens them read-only.

**Length first, then hashes.** Expected `.mst` length is
`40 + metadataBytes + S·(4 + N·(28+24V)) + 32`. A `stat` comparison detects truncation and
trailing bytes in constant memory. Only then does the worker hash.

**Worker verifies the bundle before `RENDERING`.** At claim, the worker streams both files once:

1. Hash `.mst` bytes `[0, length−32)` and compare to the footer.
2. Hash `"MST-TRACE\0" || completeMstFile || completeEventsFile` and compare to
   `SimulationRun.traceChecksum`.
3. Parse the header, metadata, snapshot ticks and event lines as in 8.5.8, checking footer,
   `eventCount` and JSON validity in the same pass.

Memory stays constant (a stream plus a small buffer). Verification duration is recorded in the
manifest. A 600 MB trace is expected to hash in seconds, not minutes; the measurement is logged,
not assumed. The browser is never asked to hash a whole trace.

**Caching.** The manifest stores `{size, mtimeMs, checksum, verifiedAt, verifyMs}`. A resume
reuses a successful verification only if size, mtime and checksum still match; otherwise it
re-verifies. A checksum mismatch always fails the job.

**Phase 7 status — implemented.** `GET /api/internal/jobs/:id/trace` and
`GET /api/internal/jobs/:id/events` are authenticated with the job's single-use page token
(query `?token=` or the `x-render-token` header), advertise `Accept-Ranges`, set `ETag` to the
trace checksum, answer `HEAD`, return `206` with one `Content-Range` (or `416` for an
unsatisfiable range), honour `If-Range` and reject multipart ranges with `400`. The
local-development `GET /api/runs/:id/trace` also serves `HEAD`, `ETag` and single ranges for
replay. The render page requests record-aligned windows and aborts on a `200` response or an
ETag mismatch; the worker independently verifies the complete bundle in constant memory before
capture (Section 8.8).

**Range contract.** `GET /api/runs/:id/trace`, authenticated with the job's single-use token as
in Section 1.6, must:

- advertise `Accept-Ranges: bytes` and return the exact length on `HEAD`;
- return `206` with a single `Content-Range` for a valid single range, and `416` for an
  unsatisfiable one;
- reject multipart ranges;
- set `ETag` to the trace checksum and honor `If-Range`;
- return data at the byte offsets requested. A `200` response to a ranged request is a protocol
  failure: the page aborts instead of accepting a full download.

The page requests record-aligned ranges starting at `40 + metadataBytes + k·recordBytes`, with at
most `TRACE_RANGE_MAX_MB` (default 32 MiB) per request; that covers the 60 s rolling window plus
prefetch at 100 marbles (≈ 12 MB without velocity, ≈ 22 MB with velocity). The first request
starts at 0 so the header and metadata are parsed before frame 0. If the server cannot satisfy
Range, a trace larger than
`TRACE_RANGE_MAX_MB` is rejected; a smaller one may be loaded fully. Either way the checksum
comes from the worker's streaming verification, and the page compares the `ETag` with the
manifest checksum.

**Failure behavior.** No partial render, no guessed data, no retry with a modified file:

| Condition | Detection | Result |
| --- | --- | --- |
| File shorter or longer than the layout predicts | `stat` vs computed length | `TRACE_TRUNCATED` / `TRACE_LENGTH_MISMATCH`; job `FAILED` |
| Footer or combined checksum differs | streaming SHA-256 | `TRACE_CORRUPT`; job and run `FAILED` |
| Unknown magic/`formatVersion`/`simulationVersionCode` | header parse | `TRACE_VERSION_UNSUPPORTED`; actionable message |
| Participant table mismatch | metadata vs header vs race | `TRACE_PARTICIPANT_MISMATCH`; job `FAILED` |
| Non-monotonic ticks, bad JSON, oversized event line | structural pass | `TRACE_STRUCTURE_INVALID`; job `FAILED` |
| Non-finite float or quaternion norm outside 1e-4 | structural pass | `TRACE_DATA_INVALID`; job `FAILED` |
| Range unsupported for a large trace, or ETag mismatch | HTTP response | `TRACE_RANGE_UNSUPPORTED`; job `FAILED` (Phase 7) |
| File changed after verification | size/mtime/checksum recheck | re-verify; mismatch → `TRACE_CORRUPT` |

### 8.5.11 Series traces (MULTI_ROUND and TOURNAMENT)

Multi-round and tournament runs execute and persist every heat they schedule — no planned heat
is skipped — in one bundle with a single continuous global tick timeline. A series is not a
plan: each heat is simulated, and its result, advancement and trace range are persisted.
`MULTI_ROUND` keeps running rounds until one survivor remains or the configured round budget is
exhausted, so it never schedules a one-marble heat and a small field may finish early.

- **Roster slots.** `marbleCount` is the full roster. Slots are ordered by `seedIndex` ascending
  and are stable for the whole bundle; the metadata participant table records
  `{slot, participantId, seedIndex, countryCode}` in that order.
- **Continuous ticks.** Heat `h` starts at `startTick = snapshotCount` after all earlier heats.
  Snapshot ticks continue without gaps, so `next.startTick = previous.endTick + 1` and the
  trace's `durationTicks` covers the whole series. `snapshotIntervalTicks` is 1.
- **Hidden slots.** In every heat snapshot, marbles not in that heat are written at
  `(0, −1000, 0)` with the identity quaternion. Replay hides those slots; a marble's screen
  position therefore never leaks across heats.
- **Per-heat seed.** Each heat derives its seed deterministically:
  `deriveHeatSeed(seed, round, heat) = (seed + (round·97 + heat + 1) · 0x9e3779b97f4a7c15) mod 2^64`,
  computed with `BigInt` and never through `Number`.
- **Countdown.** Snapshots at local ticks `0 … countdownTicks` repeat the spawn pose with physics
  and race rules gated. `race.countdown` is recorded at the heat's `startTick`, `race.start` at
  `startTick + countdownTicks`, and no finish or elimination is recorded before that tick.
- **Events.** Event records carry `round` (and series event `data.heat`). Each heat is bracketed
  by `series.heat` at its start and `series.heat.end` at its `endTick`; `series.end` is written at
  the final heat's end. A bye is executed as a real heat over one marble so every heat has a
  trace range and a persisted result.
- **Advancement.** `MULTI_ROUND` runs one heat per round over the survivors and advances the top
  `ceil(n/2)`; the final configured round advances exactly one winner, and the series stops as
  soon as one survivor remains, so a field smaller than the round budget finishes early without
  a one-marble heat. `TOURNAMENT` deals survivors into heats of at most `tournamentHeatSize`
  (default 8) in snake order and advances exactly one participant per heat: the heat winner, or,
  when every marble in the heat fell (`ELIMINATED_ALL`, no winner), the top of the heat's
  documented placement order (the last-eliminated marble). The heat result keeps `winner: null`
  and the `series.heat.end` event records `advanceReason: "ALL_ELIMINATED"`, so no fabricated
  winner is ever reported. Byes and odd counts are handled by real single-marble heats. No
  participant can appear twice in a round or advance twice. Final standings come from the
  executed heats: champion = final heat winner (null when the final heat ended with every marble
  eliminated), then final-heat placement, then latest round, placement and seed.
- **Size limit.** A series run supports at most 32 participants (API-enforced) so a full
  tournament trace remains bounded; single-heat modes keep the existing 100-marble limit.
- **Verification.** The combined checksum and footer rules in §8.5.6 are identical; verification
  proves the entire series, not one heat.

## 8.6 Frame capture, streaming and backpressure

### 8.6.1 Transport

- The render page connects to `ws://127.0.0.1:4100/render` with a single-use job token.
- Text messages carry JSON control; binary messages carry exactly one encoded frame.
- Protocol version is exchanged in `hello`; mismatches fail the job.

| Direction | Message | Purpose |
| --- | --- | --- |
| page → worker | `hello` | jobId, token, protocolVersion |
| worker → page | `configure` | width, height, fps, codec, bitrate, segmentFrames, expectedFrames, trace URL, trace checksum/ETag |
| page → worker | `ready` | GPU diagnostics, WebCodecs support, atlas/texture readiness |
| page → worker | binary frame | `[u32 frameIndex LE][payload]` |
| page → worker | `progress` | frameIndex, encodedBytes, captureMs |
| page → worker | `error` | code, message, fatal |
| page → worker | `done` | lastFrame, encoded frame count |
| worker → page | `ack` | highest contiguous frame accepted, cumulative accepted bytes |
| worker → page | `window` | advisory available frames/bytes after a write |
| worker → page | `cancel` | reason, deadline |
| worker → page | `shutdown` | close after final ack |

### 8.6.2 Binary frame format

`[4-byte little-endian frame index][payload]`. The WebSocket message boundary defines the payload
length; no separate length prefix is needed. One binary message contains exactly one complete
frame and frames are never split or combined.

- WebCodecs path: payload is one Annex-B access unit.
- JPEG path: payload is one complete JPEG image.
- Payload length is 1 byte to `RENDER_MAX_FRAME_MB` (default 8 MiB). The page checks the size
  before sending; the worker sets the socket `maxPayload` to the same value and fails the job
  with `FRAME_TOO_LARGE` rather than buffering an oversized message.
- The 4-byte header is not counted as payload in any window or byte accounting.

A 1080p JPEG at quality 0.92 is roughly 0.5–2 MB and a 1080p H.264 IDR at these bitrates is of
similar size, so 8 MiB is a safety bound, not an expected frame size.

### 8.6.3 Window and acknowledgements

The worker bounds in-flight data independently of TCP and WebSocket buffering:

```
RENDER_WINDOW_FRAMES       = 8
RENDER_WINDOW_MB           = 32
RENDER_MAX_FRAME_MB        = 8
RENDER_WS_BUFFERED_MB      = 4
RENDER_ACK_TIMEOUT_SECONDS = 15
```

Definitions, used identically by both sides:

- `payloadBytes(n)` excludes the 4-byte header.
- `inFlight = lastSentIndex − highestAckedIndex`, with `highestAckedIndex = −1` before the first
  ack.
- `outstandingBytes = Σ payloadBytes(n)` for sent, unacknowledged frames.
- `ackedBytes` is the cumulative payload accepted for a contiguous prefix.

Rules:

1. The page captures frame `n` only when all are true: `inFlight < 8`,
   `outstandingBytes + expectedPayload(n) ≤ 32 MiB`, `ws.bufferedAmount ≤ 4 MiB`, and the
   encoder queue `encodeQueueSize ≤ 2`. Otherwise it waits for `ack` or the next event-loop turn
   before doing more work. Frames are never generated ahead of this window.
2. The 8 MiB per-frame cap is below the 32 MiB window, so a legal frame always fits. If a
   configuration made `RENDER_MAX_FRAME_MB` larger than `RENDER_WINDOW_MB`, startup raises the
   effective byte window to `RENDER_MAX_FRAME_MB + 4 MiB` and logs it, so one frame is never
   split across windows. A payload above `RENDER_MAX_FRAME_MB` is rejected before sending, and
   the worker independently rejects such a message as fatal.
3. The worker advances its expected index only after the frame is accepted by its destination:
   the H.264 path after the segment write callback completes; the JPEG path after
   `stdin.write()` accepts the buffer. If `stdin.write()` returns `false`, the worker stops
   acknowledging until the stream emits `drain`, so FFmpeg backpressure propagates to the page.
4. `ack` carries the highest contiguous accepted index and cumulative accepted bytes. The page
   recomputes that byte total from its own per-frame sizes and treats a mismatch as fatal. Acks
   are batched to at most one every 4 frames or 250 ms, whichever comes first. A repeated ack is
   idempotent; a regressing index or byte count is a fatal protocol error.
5. The optional `window` message is advisory; the page always uses the stricter of its own
   computed window and the last `window` value.
6. An ack timeout applies only while frames are outstanding. No ack progress for 15 s fails the
   job with `STREAM_STALLED`; an idle page with nothing in flight is not a stall.
7. Durability happens at segment close (`fsync` plus sidecar), not per frame. A crash may lose the
   open segment; only segments with a valid sidecar are trusted.

This bounds browser memory to the window plus the encoder queue and keeps frame production paced
by the worker's actual write capacity, independent of clip length.

### 8.6.4 Ordering and timestamps

- The worker expects frame 0, then 1, 2, ... exactly. A duplicate, gap, index below the expected
  value or index ≥ `expectedFrames` is a fatal protocol error; it is never silently reordered,
  skipped or wrapped.
- Frame timestamps are derived from the index: `Math.round(index * 1_000_000 / fps)` microseconds,
  duration `Math.round(1_000_000 / fps)`. Wall-clock time and accumulated deltas are never used
  for output timing, so a 30 FPS stream is `0, 33333, 66667, ...` and a 60 FPS stream is
  `0, 16667, 33333, ...` regardless of capture speed.
- On resume, expected indices restart at the first frame of the first incomplete segment; the
  page seeks the trace to exactly that frame (8.5.9) and the first accepted frame is checked
  against the segment's recorded `firstFrame`.

### 8.6.5 Cancellation and cleanup

- `cancel` sets a flag checked between frames and aborts the encoder. No frame received after
  `cancel` is written; a late frame is discarded and logged.
- The page closes the WebSocket with code 1000 after its final `ack`.
- The worker sends `SIGTERM` to FFmpeg, waits 5 s, then kills it; deletes the open segment and all
  temporary files; marks the job `CANCELLED` (user action) or `FAILED` (error).
- Cleanup runs in a `finally` block, including after crashes, so no orphan Chromium, FFmpeg or
  temp directory remains.

### 8.6.6 Progress and ETA

- Progress is `completedFrames / expectedFrames`, reported at most every 2 s.
- ETA is computed from a rolling window of the last 120 frames: mean ms/frame plus p90, displayed
  as a range. Before 30 frames the UI says "estimating".
- A sustained throughput drop greater than 25% over 2 minutes is logged as
  `possible thermal throttling` and reflected in the ETA; output settings do not change.

## 8.7 Encoding and validation

### 8.7.1 WebCodecs detection and configuration

The page checks `'VideoEncoder' in window` and calls `VideoEncoder.isConfigSupported` for the exact
configuration before frame 0. The AVC output format is requested explicitly:

```js
const config = {
  codec: 'avc1.64002A',          // High profile, level 4.2 for 1080p60
  width, height,
  bitrate,
  framerate: fps,
  avc: { format: 'annexb' },     // explicit; never assumed
  latencyMode: 'quality',
  hardwareAcceleration: 'prefer-hardware'
};
const support = await VideoEncoder.isConfigSupported(config);
```

Rules:

- The codec string is derived from profile/level (for example `avc1.640028` for 1080p30) and must
  be accepted by `isConfigSupported`; a string is not assumed to work. The page tries High
  (`avc1.64002A`), then Main (`avc1.4D402A`), then Baseline (`avc1.42402A`) for 1080p60, records
  the accepted one, and uses JPEG if none is accepted with Annex-B output.
- `avc: { format: 'annexb' }` is required for the streaming/remux design. Chromium documents this
  as the encoder option, but support is confirmed per build and per platform by
  `isConfigSupported` plus inspection of the first encoded chunk for Annex-B start codes. Some
  Chromium builds and hardware backends emit only length-prefixed `avc` (AVCC) output. An AVCC
  stream is never fed to `-f h264` as if it were Annex-B. If Annex-B is rejected or the chunks
  are AVCC, the job uses the JPEG path; an AVCC→Annex-B conversion is permitted only if the PoC
  in 8.7.7 implements and verifies it for the selected encoder. This refines the simplification
  in Section 2.4, which says WebCodecs produces Annex-B; the format is configured and verified
  here.
- `metadata.decoderConfig.description` (the `avcC` record, when present) is hashed and compared
  across every keyframe. For Annex-B it is often in-band only, in which case SPS/PPS bytes are
  hashed instead. A change mid-job is a `CODEC_CONFIG_CHANGED` failure, not silently concatenated.
- The encoder's output callback receives one `EncodedVideoChunk` per frame. The worker copies it
  with `chunk.copyTo()` and sends exactly that byte sequence as one access unit; chunks are not
  re-split, merged or length-prefixed. `chunk.type` (`key`/`delta`) is recorded.
- Each frame's `timestamp` and `duration` are set from the frame index (8.6.4). Frames are closed
  after `copyTo`.
- The first frame of every segment is requested with `keyFrame: true` **and** the bitstream is
  verified to contain an IDR (NAL type 5). In-band SPS (7) and PPS (8) must precede it; if the
  encoder emits them only once at stream start, the worker prepends the cached parameter sets
  from the first keyframe, provided their hash matches, or fails the segment. The keyframe
  request alone is not proof of independent decodability.
- The encoder is configured once per session and never reconfigured mid-job. `encoder.flush()`
  runs before `done` and before the final segment is closed.

### 8.7.2 WebCodecs self-test

Before the real capture, the page encodes 30 synthetic frames at the job resolution and verifies:

- 30 output chunks, the first marked `key`, SPS/PPS present before the first IDR;
- chunk timestamps exactly `0, 16667, ...` for 60 FPS or `0, 33333, ...` for 30 FPS, with
  matching durations;
- payloads are Annex-B (start codes present);
- no encoder error.

Failure switches the job to JPEG fallback and records the reason. A successful probe is not a
claim about sustained hardware acceleration and does not prove that segments are independently
decodable; 8.7.7 tests that separately.

### 8.7.3 Remuxing the H.264 path

The worker persists verified segment files; it does not pipe the live stream directly into the
final muxer. At `MUXING`, it streams the concatenated Annex-B segments into FFmpeg and copies the
video bitstream:

```
ffmpeg -hide_banner -y -f h264 -framerate <fps> -i pipe:0 -i audio.wav \
  -map 0:v:0 -map 1:a:0 -c:v copy -tag:v avc1 \
  -c:a aac -b:a 192k -ar 48000 -movflags +faststart out.mp4
```

- Before concatenation, each segment's sidecar checksum and `codecConfigHash` are verified and
  must be identical across segments. A mismatch is refused with `CODEC_CONFIG_CHANGED`; it is
  never concatenated and hoped to decode.
- `-c:v copy` is used because WebCodecs already encoded the video. The FFmpeg encoder chain in
  8.7.4 does **not** apply to this path.
- `-framerate` reconstructs constant frame timing from the raw stream. FFmpeg assigns PTS in
  display order, so B-frames (if the encoder emits them) do not reorder output frames, but this
  is verified rather than assumed: `ffprobe -count_frames` must report exactly `expectedFrames`
  and the duration must equal `expectedFrames/fps` within one frame. A short, long or duplicated
  result fails the job.
- The final stream is checked for `pix_fmt=yuv420p` and an MP4-compatible H.264 profile (8.7.5).
  If the encoder produced 4:4:4 or 10-bit output, the H.264 path is rejected and the job falls
  back to JPEG, which normalizes to 4:2:0 8-bit.

### 8.7.4 JPEG fallback and FFmpeg encoder verification

The JPEG path streams frames to FFmpeg (`image2pipe`, MJPEG quality 0.92) and lets FFmpeg encode.
It does **not** rely on the segment muxer's keyframe-aligned splitting, which can yield 299- or
301-frame segments. Instead the worker starts one FFmpeg process per segment and writes exactly
`fps × RENDER_SEGMENT_SECONDS` JPEG frames (300 at 30 FPS, 600 at 60 FPS), then closes stdin:

```
ffmpeg -hide_banner -y -f image2pipe -framerate <fps> -i pipe:0 \
  -c:v <verified-encoder> <encoder-quality-args> -g <2×fps> -fps_mode passthrough \
  -output_ts_offset <segmentIndex × 10> \
  -f mpegts storage/renders/<jobId>/seg-00001.ts
```

Each process starts with a keyframe. A separate process would otherwise restart PTS at zero, so
each segment is written with `-output_ts_offset` equal to its start time; the joined TS timeline
is then continuous. At `MUXING`, the worker joins the TS files in order and remuxes to MP4 with
`-c copy` (adding audio in the same pass). Segment boundaries are exact by construction, so a
resume starts at a known frame. A segment whose post-close `ffprobe` frame count differs from the
expected count is deleted and re-rendered; it is never trusted. `-reset_timestamps 1` is not used
anywhere, because resetting clocks would break the joined timeline and A/V sync. The JPEG path
therefore has the same recovery points as the H.264 path.

Its encoder is selected and verified as follows, in order:

1. `ffmpeg -hide_banner -encoders` confirms the name exists. This is necessary, not sufficient.
2. Functional test of `h264_qsv`: encode 30 frames of `testsrc2` at the job resolution with a
   20 s timeout, write a temporary MP4, and verify with `ffprobe` that 30 frames exist and the
   file decodes. Non-zero exit, empty output or a fallback message fails the test.
3. Functional test of `h264_mf` with the same criteria.
4. Functional test of `libx264 -preset veryfast -crf 20`; this is the guaranteed fallback.
5. The selected encoder, its test result, FFmpeg version and date are written to the job manifest
   and `docs/benchmarks.md`. The worker re-runs the probe at startup and when the FFmpeg path or
   version changes.

If `FFMPEG_ENCODER` pins a specific encoder, only that encoder is tested. A failed pinned encoder
fails the job; it does not silently fall back. Hardware acceleration is reported as verified only
after the functional test passed.

### 8.7.5 MP4 validation

Every completed export is validated before the job can become `COMPLETED`:

Video, from `ffprobe -count_frames`:

- `codec_name=h264`; `profile` is Baseline, Main or High, 8-bit (the actual value is recorded).
  High 10 and 4:2:2/4:4:4 profiles fail; `pix_fmt=yuv420p` is required.
- Width and height exactly match the job; `avg_frame_rate` and `r_frame_rate` equal the job FPS.
- `nb_read_frames` equals `expectedFrames` exactly.
- The video stream duration differs from `expectedFrames/fps` by at most one frame.

Container and decode:

- `ffmpeg -v error -i out.mp4 -f null -` exits 0 with empty stderr (full decode pass).
- Fast start is checked by parsing top-level box sizes/types: `moov` must start before `mdat`.
  `ftyp` and `free` may appear around them; the check is on file offsets, not on the presence of
  a flag.
- File size is non-zero and equals the recorded `VideoExport.bytes`; SHA-256 is stored in
  `VideoExport.checksum`.

Audio:

- **With audio**: exactly two streams; audio is AAC-LC, 48 kHz, 2 channels; its `start_time` is
  within 20 ms of the video and its duration is within 50 ms (an AAC encoder-priming allowance
  that is larger than one 60 FPS frame). A Phase 8 fixture places click cues at known ticks; the
  decoded offset between cue and expected sample must be ≤ 40 ms. The measurement decodes the
  exported audio to 48 kHz s16le, finds the first sample above a fixed threshold around each cue,
  and compares it with `round(t·48000)`.
- **Without audio** (music and SFX muted by the user): exactly one stream, produced with
  `-map 0:v:0 -an` and no audio input. An unexpected audio stream fails validation just as a
  missing one would. The two mux variants differ only in audio mapping; video settings are
  identical.

Any mismatch fails the job with the probe output attached to the logs. A malformed MP4 is never
presented as a successful export.

### 8.7.6 Bitrate presets

Initial values, to be tuned only by measurement:

| Preset | Resolution | FPS | Video bitrate | Audio |
| --- | --- | --- | --- | --- |
| Draft | 1280×720 | 30 | 4–6 Mbps | AAC 128 kb/s |
| Standard | 1920×1080 | 30 | 8–12 Mbps | AAC 192 kb/s |
| Final | 1920×1080 | 60 | 12–16 Mbps | AAC 192 kb/s |
| Shorts | 1080×1920 | 60 | 12–16 Mbps | AAC 192 kb/s |

Audio is mixed once (music bed, SFX cues, −14 LUFS normalization) and muxed at 48 kHz.

### 8.7.7 Segmentation proof-of-concept (Phase 7 gate)

A single-session smoke test cannot prove that segments are independently decodable or that a
checkpoint resume produces a valid stream. Before any resume claim, run this PoC on the target
machine and store its artifacts and results in `docs/benchmarks.md`.

Procedure:

1. Use the exact 1080p60 configuration from 8.7.1 (repeat at 720p30).
2. Encode three segments of 60 frames each (180 total) with **three separate encoder instances**:
   configure, encode 60 frames with `keyFrame: true` on the first, `flush()`, close; repeat.
   Then repeat the whole run with one encoder instance kept open across all segments as a control.
3. Persist `seg-0.h264`, `seg-1.h264`, `seg-2.h264`. Record the SPS/PPS bytes and
   `decoderConfig.description` hash for each segment.
4. For each segment independently: scan Annex-B NALs (SPS 7 and PPS 8 must precede IDR 5);
   remux alone with `ffmpeg -f h264 -framerate 60 -i seg.h264 -c copy seg.mp4`; require
   `nb_read_frames=60`, duration 1.000 s, `pix_fmt=yuv420p`; decode it alone.
5. Byte-concatenate the three segments in order, remux with 8.7.3, and require
   `nb_read_frames=180`, duration 3.000 s, CFR 60, `pix_fmt=yuv420p`, Baseline/Main/High
   8-bit profile, a clean full decode and `moov` before `mdat`.
6. Also remux a stream built from segments 0 and 2 only (skipping 1) and require exactly
   120 frames and 2.000 s, proving that each segment begins with an independent IDR. Silent
   frame loss or a decode error fails the PoC.

| Observation | Required decision |
| --- | --- |
| SPS/PPS identical across instances; all checks pass | Cross-session resume by concatenation is allowed |
| SPS/PPS differ across instances | Raw concatenation is not safe; test per-segment fMP4/TS muxing, or disable resume and re-render from frame 0; record the choice |
| Segment alone fails to decode | The forced keyframe is insufficient; add cached SPS/PPS or abandon the H.264 resume path |
| Concatenated frame count or duration differs | The remux plan is rejected; fix or use the JPEG/TS path |
| Pixel format is not 4:2:0 8-bit | H.264 path rejected for MP4; use JPEG fallback |

The PoC is a test artifact, not application code: `scripts/poc-segmentation.ts`
(`pnpm poc:segmentation`) implements it. The measured run is recorded in
[`docs/benchmarks.md`](benchmarks.md) §8.7.7; on the target machine separate-instance SPS/PPS
are identical, every segment decodes alone, and the 180-frame and 120-frame concatenations have
exact frame counts with `moov` before `mdat`.

## 8.8 Checkpoints and recovery

Render work is segmented so a crash or thermal pause does not discard the whole job.

- `RENDER_SEGMENT_SECONDS = 10` by default; frames per segment = `fps × seconds` (300 at 30 FPS,
  600 at 60 FPS). The final segment holds the remainder, `expectedFrames − completedFrames`.
- Every segment starts with a forced IDR frame and has a sidecar:
  `{ firstFrame, frameCount, bytes, sha256, codecConfigHash, firstPts }`. `codecConfigHash` is
  SHA-256 over the SPS/PPS NAL bytes (or the `avcC` description when that is the only form).
  The sidecar is written only after the segment file is closed, `fsync`ed and hashed. A segment
  without a valid sidecar is deleted and re-rendered; it is never trusted.
- `storage/renders/<jobId>/job.json` holds the job manifest: preset, warnings, GPU diagnostics,
  encoder probe, expected frame count, trace checksum, verification result and segment list.
- On claim and on retry, the worker scans segments, verifies checksum, frame continuity and
  `codecConfigHash`, and resumes at the first missing segment. Completed segments are never
  re-rendered.
- Resume uses the formulas in 8.5.9: `firstPts` must equal `round(firstFrame·1e6/fps)`, and the
  trace is seeked to `floor(firstFrame·60/fps / q)`. No timing state is carried over.
- The H.264 path concatenates verified `.h264` segments at `MUXING`; the JPEG path concatenates
  MPEG-TS segments and remuxes to MP4.
- If a resume produces a different SPS/PPS (`codecConfigHash` mismatch), the PoC decision in
  8.7.7 applies: use the verified per-segment muxing path, or restart the job from frame 0 once.
  The worker never concatenates mismatched configurations.
- Maximum attempts remain 3 (Section 1.8). A resume starts a fresh Chromium session and a new
  encoder; `RENDER_MAX_CONTEXT_LOSSES` governs in-session context recovery separately.
- At completion, `expectedFrames` (8.5.9), the sum of segment frame counts and the `ffprobe`
  frame count must all match. A mismatch fails the job; frames are never silently skipped.

## 8.9 Memory strategy

- The browser never loads a whole long trace. `/runs/:id/trace` supports HTTP `Range`; the render
  page keeps a rolling window (`TRACE_WINDOW_SECONDS = 60`, prefetch 10 s) and drops old data.
  At 100 marbles, 60 s ≈ 10.1 MB without velocity (≈ 18.7 MB with velocity). If `Range` is
  unavailable, traces above `TRACE_RANGE_MAX_MB` are rejected with an explanation rather than
  loaded wholesale.
- The worker streams checksum verification and segment writes; it does not hold the trace or the
  video in RAM.
- Per-job browser budget: atlases ≈ 24 MB, two 1080p RGBA canvases ≈ 17 MB, geometry/textures
  job-dependent, encoder queue ≤ 2 frames. Target Chromium working set 0.8–1.5 GB.
- Concurrency is **1** render job. Starting a second job while one is active is rejected by the
  queue, not queued silently.

**Per-process monitoring.** The worker, Chromium and FFmpeg are separate process trees.
`process.memoryUsage()` measures only the Node worker; it is never used as a proxy for Chromium
or FFmpeg. Each sample records:

| Process | Measurement | Notes |
| --- | --- | --- |
| Node worker | `process.memoryUsage().rss` | Also records `heapUsed` for diagnostics |
| Chromium tree | Sum of `WorkingSetSize` for the browser PID tree | Root PID from Playwright; children enumerated recursively; the job's unique profile path is a secondary match, not the sole identifier |
| Chromium JS heap | CDP `Performance.getMetrics` → `JSHeapUsedSize` via a Playwright CDP session | Renderer-process JS heap only, not total memory; `page.metrics()` is a Puppeteer API and is not used |
| FFmpeg | `WorkingSetSize` for the recorded child PID | One FFmpeg at a time |
| System | `os.freemem()` / `os.totalmem()` | Physical memory available to the OS (`ullAvailPhys` on Windows); Task Manager may differ slightly |

On Windows, one non-interactive PowerShell `Get-CimInstance Win32_Process` query returns the
tree in a single call; the worker filters by the known PIDs and the unique profile path. The
query has a 3 s timeout and runs on a serialized `RENDER_MEMORY_SAMPLE_SECONDS` (10 s) timer,
never overlapping. Query failure is recorded as `memorySampleUnavailable`; three consecutive
failures raise a visible warning but do not fail the job by themselves. A zero or implausible
system-memory reading is treated as unavailable, not as low memory. Dedicated GPU memory is not
portably measurable; the GPU process is included in the Chromium tree and no VRAM number is
claimed.

Thresholds are estimates, configurable and not benchmark results:

| Limit | Warn | Abort |
| --- | --- | --- |
| Node worker RSS | 512 MB | 1024 MB |
| Chromium tree working set | 1500 MB | 2048 MB |
| FFmpeg working set | 400 MB | 700 MB |
| System available physical memory | < 2048 MB | < 1536 MB |

`WorkingSetSize` includes shared pages, so the Chromium and FFmpeg totals overstate private
memory; the limits are deliberately conservative.

The rows map to `RENDER_MEMORY_WARN_MB` / `RENDER_MEMORY_ABORT_MB` (Node),
`RENDER_CHROMIUM_WARN_MB` / `RENDER_CHROMIUM_ABORT_MB`,
`RENDER_FFMPEG_WARN_MB` / `RENDER_FFMPEG_ABORT_MB`, and `RENDER_SYSTEM_WARN_MB` /
`RENDER_SYSTEM_MIN_FREE_MB` (8.15).

Three consecutive samples above an abort limit, or available physical memory below 1536 MB, stop
capture immediately, discard the open (unfinished) segment rather than risk failing while
finalizing it, keep completed segments, mark the job `FAILED` with `RESOURCE_MEMORY`, and clean
up. A single spike is logged, not acted on. Disk pressure is different: it stops at a segment
boundary so the open segment can be closed safely (8.10).

Closing the development preview browser before a long render is recommended in the UI; it is
never done automatically.

## 8.10 Disk monitoring and retention

Disk checks are phase-based, not per-frame. A per-frame `statfs` call is forbidden.

| Check | When | Action below threshold |
| --- | --- | --- |
| Pre-flight | Job creation (API) and claim (worker) | Reject with cleanup guidance |
| Periodic | Every `RENDER_DISK_CHECK_SECONDS` (10 s) during `RENDERING` | Pause capture, close segment, fail safely |
| Before segment | Each new segment file | Do not start the segment |
| Before mux | `MUXING` start | Fail before writing the final file |
| After cleanup | Terminal state | Verify temp removal |

Thresholds:

- `RENDER_MIN_FREE_GB = 8` before a job, or `1.5 ×` the estimated peak, whichever is larger.
- `RENDER_DISK_FLOOR_GB = 2` hard floor; crossing it stops capture at the next segment boundary,
  closes the open segment, and marks the job `FAILED` with code `DISK_LOW` in `errorMessage`.
- Estimated peak = trace (if newly generated) + video segments + final MP4 + audio + 10% margin.
  The H.264 path concatenates segments into FFmpeg at `MUXING`, so the peak is segments plus the
  final file, not a third copy.
- `TRACE_MAX_MB = 1800` caps a generated trace. The cap exists because `SimulationRun.traceBytes`
  is a Prisma `Int` (32-bit, max 2,147,483,647); a larger trace would need a schema change
  (8.16). The API rejects a config whose projected trace (8.5.7) exceeds the cap or the free-space
  budget.
- `VideoExport.bytes` is also `Int`, and this is tighter: a 60-minute 1080p60 export at 12 Mbps is
  about 5.4 GB and would overflow it. Until the column becomes `BigInt`, job creation rejects a
  projected export above 2,000,000,000 bytes with an explicit "schema capacity" message. It never
  records a truncated size or silently lowers the bitrate. This is a release blocker for
  long-form 1080p60 and is listed in 8.16.

Footprint estimates:

| Item | Size |
| --- | --- |
| `node_modules` (all workspaces) | 1.2–2.0 GB |
| Playwright Chromium | 0.4–0.5 GB |
| Database + migrations | < 100 MB |
| Flag sources (512×288, ~250 countries) | 30–60 MB |
| Trace, 100 marbles, 10 min (8.5.7) | ≈ 101 MB |
| Trace, 100 marbles, 60 min | ≈ 606 MB |
| Render temp, 10 min 1080p60 at 12 Mbps | ≈ 1.8 GB (segments + final + audio) |
| Export, 1080p60 12 Mbps | ≈ 90 MB per minute |
| Export, Shorts 1080×1920 15 Mbps | ≈ 112 MB per minute |

Retention: keep the last 5 exports per project; warn above 15 GB of exports. Cleanup removes
selected exports, abandoned traces and temp folders only after confirmation. With 26 GB free, a
20-minute 1080p60 film plus temp and tooling fits, but a large library does not; freeing space or
using an external drive is a user decision the app never makes silently.

## 8.11 Thermal and power behavior

The i5-6300U is a 15 W part and will throttle during sustained work. The consequence is slower
capture/encoding, not incorrect output.

- One job at a time; no preview rendering during an export.
- Prefer a verified hardware encoder when available; it offloads work from the CPU.
- Segments and checkpoints preserve completed work across thermal pauses or cancellations.
- Throughput is monitored; a > 25% drop over 2 minutes is logged as suspected throttling and the
  ETA adjusts. No output setting changes automatically.
- The UI shows measured speed and a rolling ETA, never a fixed promise.
- Power-plan, antivirus or GPU-driver changes are documented as optional measures and are never
  applied by the application.

## 8.12 Benchmark protocol

Benchmarks are stored in `docs/benchmarks.md` with commit, date, AC/battery state, ambient/thermal
state, background apps, package versions, Chromium version, GPU renderer string, headless/headed
mode, launch flags and encoder verification result.

Procedure: for preview, 60 s warm-up then 10 s measurement, three runs, reporting median and
p95. For render jobs, one warm-up clip (discarded) then three measured 60 s clips. No result is
quoted without a stored entry.

Preview matrix:

- 10, 20, 50, 100 marbles at 1280×720 @ 30 (baseline).
- 10 and 20 marbles at 1920×1080 @ 30; 1920×1080 @ 60 only as an experimental measurement.
- Metrics: physics ms, render ms, overlay/JS ms, frame ms, FPS, JS heap, draw calls, triangles,
  texture count, body count, active quality state, WebGL version, renderer string,
  `MAX_TEXTURE_SIZE`, software-detection result.

Determinism matrix:

- 600 ticks, fixed seed, three runs; checksums must match.
- Trace header validation and combined checksum verification.

Render matrix:

- 60 s clips at 720p30, 1080p30 and 1080p60 (where offered).
- Both capture paths (WebCodecs and JPEG) on the same machine.
- Metrics: capture ms/frame, encode ms/frame, write ms/frame, sustained fps, segment count,
  chosen encoder and verification, peak Node RSS, peak Chromium tree working set, peak FFmpeg
  working set, Chromium JS heap peak, system available-memory minimum, `bufferedAmount` peak, ack
  latency, stall count, output bytes, `ffprobe` frame count, ETA error after 30 frames.
- Segmentation PoC (8.7.7) results are stored as a separate benchmark entry, including whether
  SPS/PPS matched across independent encoder instances.

## 8.13 Performance gates and decision rules

### Phase 2 (before the render worker exists)

| Gate | Question | If it fails |
| --- | --- | --- |
| G2.1 | Does Chromium expose hardware WebGL (ANGLE/D3D11), and what is the renderer string? | Test headed mode; if still software, document and cap preview |
| G2.2 | Do 10 marbles hold 33.3 ms p95 at 720p30? | Lower preset; document measured limits |
| G2.3 | Is 100-marble physics ≤ 9 ms p95? | Preview runs slower than real time with a warning; consider a physics Worker |
| G2.4 | How many draw calls do the marble batches and scene actually use? | Optimize or accept with a recorded budget |
| G2.5 | Is headless GPU capture viable for Phase 7? | Architecture note with a headed/software fallback before Phase 7 starts |
| G2.6 | Is WebGL2 available with `MAX_TEXTURE_SIZE ≥ 2048`, and does a 120-frame diagnostic scene classify as hardware or unverified? | WebGL1-only is unsupported; software is labeled and preview capped |

### Phase 7 (capture pipeline)

| Gate | Question | If it fails |
| --- | --- | --- |
| G7.1 | Does WebCodecs accept `avc.format = "annexb"` and pass the 30-frame self-test? | Use JPEG fallback and label it |
| G7.2 | Does each preset meet its throughput gate (8.1.2)? | Final 1080p60 is disabled; Standard may be labeled slow with an explicit warning |
| G7.3 | Do expected, received and `ffprobe` frame counts match exactly? | Fail the job; never ship a short or duplicated video |
| G7.4 | Does memory stay bounded for a 60 s capture? | Tighten the window; fail with diagnostics if still unbounded |
| G7.5 | Does cancel leave zero Chromium/FFmpeg processes and temp files? | Fix before Phase 8 |
| G7.6 | Can a job resume from the last verified segment? | Fix or remove checkpoint claims |
| G7.7 | Does the multi-segment PoC (8.7.7) pass: standalone decode, identical config, exact 180-frame remux? | Use the verified alternative (per-segment muxing or JPEG) or disable resume; never claim it works |
| G7.8 | Does the worker verify the trace checksum before frame 0, and does Range return `206` with correct offsets and ETag? | Reject long traces rather than loading them whole; fix the endpoint before Phase 8 |
| G7.9 | Do duplicate, gap and out-of-order frame injections fail loudly without corrupting output? | Fix the protocol; silent recovery is not acceptable |

### Phase 8 (encoding and audio)

| Gate | Question | If it fails |
| --- | --- | --- |
| G8.1 | Does the encoder functional test pass for QSV, MF or x264? | Record and use the first verified encoder; never claim unverified hardware |
| G8.2 | Does every MP4 pass the 8.7.5 validation? | Fix the pipeline; a failed validation is a failed job |
| G8.3 | Does the click-cue fixture measure audio offset ≤ 40 ms and duration within 50 ms? | Fix the cue timeline before enabling audio |
| G8.4 | Does a no-audio export validate as exactly one stream, and an audio export as exactly two? | Fix the mux mapping; an unexpected or missing stream is a failure |

### Decision rules

| Measured outcome | Required response |
| --- | --- |
| 1080p60 below 2 fps or self-test unstable | Final defaults to 1080p30; 1080p60 disabled with an explanation |
| WebCodecs Annex-B unsupported | JPEG fallback; the job manifest records why |
| QSV fails | Try MF, then x264; record the verified choice |
| Headless WebGL is software-only | Test headed; if unchanged, render still works but is labeled software and slow |
| 100 marbles exceed physics budget | Preview slows and reports; never change `dt` or remove marbles |
| Disk below threshold | Stop safely with `DISK_LOW`; leave completed segments for a later retry |
| Segment SPS/PPS differ across encoder sessions | Use the verified per-segment muxing path, or disable cross-session resume and restart from 0 |
| Range or ETag unavailable for a long trace | Reject with `TRACE_RANGE_UNSUPPORTED`; never download and buffer the whole file |
| Memory sampling unavailable | Warn in the UI and logs; never report a measured peak that was not measured |
| WebGL context lost more than twice | Fail with `GPU_CONTEXT_LOST`; keep segments and diagnostics |

## 8.14 Unresolved technical risks

These are unknown until measured and must not be presented as solved:

1. **Headless GPU on HD 520.** Chromium headless may fall back to SwiftShader on this machine.
   Phase 2 must determine whether hardware ANGLE works headless or only headed.
2. **WebCodecs Annex-B support and stability.** The explicit `annexb` format may be rejected, or
   a hardware backend may emit AVCC only. Per-build behavior is unverified until 8.7.2 and 8.7.7
   run; the JPEG fallback must be proven, not assumed.
3. **Quick Sync availability.** `h264_qsv` may require an Intel oneVPL runtime that is not present;
   `h264_mf` may also fail. `libx264` is the only guaranteed encoder.
4. **100-marble physics at 60 Hz.** The 9 ms p95 target is plausible but unproven on 2 cores.
5. **1080p60 feasibility.** Rendering plus encoding 3,600 frames may be too slow to offer normally;
   the gate decides.
6. **Thermal throttling.** A 15 W CPU may lose 25–50% throughput during long jobs; checkpointing
   limits the damage but cannot prevent it.
7. **Disk headroom.** 26 GB is tight for multiple long 1080p60 exports with temp copies; retention
   and external storage are user decisions.
8. **Chromium memory growth.** Long captures may grow the JS heap or GPU memory. Per-process
   sampling via PowerShell and the frame window are mitigations, not guarantees; dedicated VRAM
   is not measurable.
9. **Remux timestamp and parameter correctness.** Raw H.264 timestamps reconstructed with
   `-framerate`, B-frame ordering and SPS/PPS stability across encoder instances must be verified
   by 8.7.7 and by frame count and duration on every job.
10. **Flag atlas quality.** Aspect-preserving packing and sphere mapping may look poor at the
    poles. Phase 3 validated orientation on the Flag Lab grid; pole and seam appearance remain
    a visual review item for later camera work.
11. **Driver variance.** Intel driver updates can change WebGL/encoder behavior; probes re-run at
    startup and benchmark entries record the environment.
12. **Cross-session encoder parameter stability.** Chrome may choose different SPS/PPS for a new
    encoder instance; until 8.7.7 measures it, checkpoint resume is a design goal, not a
    guarantee.
13. **Process-monitoring fidelity.** Windows can reparent browser children; PowerShell sampling
    costs a few hundred milliseconds and may be blocked by policy. A failed sample is reported,
    not replaced with a fabricated number.
14. **32-bit size fields.** `SimulationRun.traceBytes` and `VideoExport.bytes` are Prisma `Int`.
    The 1.8 GB trace cap keeps traces safe, but a 60-minute 1080p60 export (~5.4 GB) exceeds
    `Int`; job creation blocks it until the `BigInt` migration is approved and applied (8.16).
15. **A/V sync measurement.** A click-cue fixture is a defined test, not yet executed; real audio
    may reveal device/client clock differences that the container duration check cannot see.

## 8.15 Configuration keys introduced by this section

These names are fixed here and will be added to `.env.example` in the phase that implements them:

```
RENDER_MIN_FREE_GB=8
RENDER_DISK_FLOOR_GB=2
RENDER_DISK_CHECK_SECONDS=10
RENDER_SEGMENT_SECONDS=10
RENDER_MAX_FRAME_MB=8
RENDER_WINDOW_FRAMES=8
RENDER_WINDOW_MB=32
RENDER_WS_BUFFERED_MB=4
RENDER_ACK_TIMEOUT_SECONDS=15
RENDER_MAX_CONTEXT_LOSSES=2
TRACE_WINDOW_SECONDS=60
TRACE_RANGE_MAX_MB=32
TRACE_MAX_MB=1800
RENDER_MEMORY_SAMPLE_SECONDS=10
RENDER_MEMORY_WARN_MB=512
RENDER_MEMORY_ABORT_MB=1024
RENDER_CHROMIUM_WARN_MB=1500
RENDER_CHROMIUM_ABORT_MB=2048
RENDER_FFMPEG_WARN_MB=400
RENDER_FFMPEG_ABORT_MB=700
RENDER_SYSTEM_WARN_MB=2048
RENDER_SYSTEM_MIN_FREE_MB=1536
FFMPEG_ENCODER=auto            # auto | qsv | mf | libx264
```

`RENDER_MIN_FREE_GB`, `RENDER_MAX_ATTEMPTS` and `FFMPEG_ENCODER` already exist in Section 6; the
rest are named here for the implementing phase. No configuration change is made by this
document; it defines the contract.

## 8.16 Documents that require a later, separate update

Each is a known inconsistency, not a hidden one. Section 1.6 now defers to the §8.5 contract
and is no longer listed here.

1. **Section 1 flow C step 6** and **Section 2.4** describe FFmpeg as encoding and assume
   Annex-B. The H.264 path only remuxes (`-c:v copy`); FFmpeg encodes on the JPEG path. Both
   sections should point to 8.7.1 and 8.7.3 for the configured/verified behavior.
2. **Section 4** `SimulationRun.traceBytes` and `VideoExport.bytes` are `Int`. The trace cap keeps
   the first in range, but a 60-minute 1080p60 export (~5.4 GB) overflows the second. A `BigInt`
   migration is a **release blocker** for long-form 1080p60, not an optional cleanup.
   `SimulationRun` also lacks a distinct `CORRUPT` status, so failures currently use `FAILED`
   plus an error code.
3. **Section 6** `.env.example` must add the keys in 8.15 when the worker phase starts.
4. **Section 3** does not list the 8.7.7 segmentation PoC test; it belongs under `tests/e2e/` or
   `scripts/` in Phase 7.
5. **Section 1.8** retry rule (3 attempts) is referenced, not changed.

No other document was modified.
