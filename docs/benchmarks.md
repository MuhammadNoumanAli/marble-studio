# Benchmarks

Measured results only. Every entry records the date, commit, machine, versions and
browser flags. Nothing here is a target or a prediction; failed or slow measurements
are recorded as measured.

## Phase 2 — WebGL probe (G2.1, G2.5, G2.6)

- Date: 2026-12-12T20:58:08.698Z
- Commit: 3ed6a28
- Machine: Intel(R) Core(TM) i5-6300U CPU @ 2.40GHz, 15.9 GiB RAM (5.3 GiB free)
- OS: win32 x64, Node v22.12.0
- Browser: Playwright Chromium (see package.json), viewport 1280×720, DPR 1

Diagnostic scene: demo arena, 10 marbles, 120 rendered frames, 1 s warm-up, 1280×720.

| Configuration | API | Renderer | Classification | Non-black pixels | Frame p95 | Rendered |
| --- | --- | --- | --- | --- | --- | --- |
| headless · ANGLE D3D11 | WebGL 2 | ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11) | hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11) | 87.2% | 16.8 ms | yes |
| headless · default flags | WebGL 2 | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | software rendering (slow) | 87.2% | 200.1 ms | yes |
| headless · ANGLE GL | WebGL 2 | ANGLE (Intel, Intel(R) HD Graphics 520, OpenGL 4.5.0) | hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520, OpenGL 4.5.0) | 87.2% | 16.8 ms | yes |
| headless · SwiftShader fallback | WebGL 2 | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | software rendering (slow) | 87.2% | 383.3 ms | yes |
| headed · ANGLE D3D11 | WebGL 2 | ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11) | hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11) | 87.2% | 17.8 ms | yes |

### Phase 2 gate reading

Best measured configuration: **headless · ANGLE D3D11** — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11), hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11), diagnostic p95 16.8 ms.

- G2.1 (WebGL renderer and flags): a hardware-classified configuration exists (see table).
- G2.5 (headless capture viability): headless Chromium rendered a non-black frame (87.2% non-black, hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11)).
- G2.6 (WebGL2 + texture size): WebGL2 with MAX_TEXTURE_SIZE 16384.
- Headed Chromium: ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11), hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11).

Measured headless capture is hardware-verified on this machine. Phase 7 may plan on headless
Chromium with these flags, but must still re-run the paired diagnostic at job start; the claim
is per job and per machine, never permanent (docs/08 §8.3.5).

## Phase 2 — Marble simulation benchmark (G2.4)

- Date: 2026-12-12T20:59:27.304Z
- Commit: 3ed6a28
- Machine: Intel(R) Core(TM) i5-6300U CPU @ 2.40GHz, 15.9 GiB RAM (5.0 GiB free)
- OS: win32 x64, Node v22.12.0
- Browser: Playwright Chromium (see package.json), viewport 1280×720, DPR 1
- Command: `pnpm bench:sim --preset=low --warmupMs=2000 --measureMs=10000`
- Scenario: `/bench.html` benchmark mode, demo arena, preset **low**, 2000 ms warm-up, 10000 ms measurement, seed `5eed0000c0ffee01`.
- Renderer: ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11) — classification **hardware verified — ANGLE (Intel, Intel(R) HD Graphics 520 (0x00001916) Direct3D11 vs_5_0 ps_5_0, D3D11)** for this diagnostic.

| Marbles | Effective FPS | Frame p50 | Frame p95 | Sim step p50 | Sim step p95 | Draw calls | Triangles | Gate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | 30.1 | 33.3 | 33.4 | 0.2 | 0.7 | 13 | 4972 | within 2 ms |
| 20 | 30.1 | 33.3 | 33.4 | 0.4 | 0.8 | 13 | 8492 | within 3 ms |
| 50 | 30.1 | 33.3 | 33.4 | 0.5 | 1.1 | 13 | 19052 | within 6 ms |
| 100 | 30.1 | 33.3 | 33.4 | 1.1 | 2.0 | 13 | 36652 | within 9 ms |

Frame timings are wall-clock between rendered frames with the preset's render cap applied.
Sim step timings cover `SimulationRunner.advance()` (physics stepping only). Budgets:

- 10 marbles: physics step p95 target 2 ms
- 20 marbles: physics step p95 target 3 ms
- 50 marbles: physics step p95 target 6 ms
- 100 marbles: physics step p95 target 9 ms

All runs produced frames. Slow results are recorded as measured; the preview may report "simulation slower than real time" (docs/08 §8.1.1).

Reminder: preview budgets are p95 targets, not averages, and this machine is the documented
15 W i5-6300U target. Results above do not change the fixed 1/60 s simulation step.

## 8.7.7 Segmentation proof-of-concept (Phase 7 gate)

- Date: 2026-12-14T06:02:46.897Z
- Commit: 6de8014
- Machine: Intel(R) Core(TM) i5-6300U CPU @ 2.40GHz, 15.9 GiB RAM (4.6 GiB free)
- OS: win32 x64, Node v22.12.0
- Browser: Playwright Chromium (see package.json), viewport 1280×720, DPR 1
- FFmpeg: ffmpeg version 8.0.1-essentials_build-www.gyan.dev Copyright (c) 2000-2025 the FFmpeg developers
- Page: WebCodecs H.264 High `avc1.64002A`, Annex-B, prefer-hardware, 5 Mbps, keyframe every 60 frames
- Artifacts: `storage/bench/segmentation-2026-12-14T06-02-15-986Z/`, summary `test-results/gpu/segmentation-poc.json`

| Variant | Segment | Frames | Duration | Bytes | SPS/PPS hash | Decode alone |
| --- | --- | --- | --- | --- | --- | --- |
| separate | 0 | 60 | 2.000 s | 612125 | `a9f2f8a0d45b3513…` | pass |
| separate | 1 | 60 | 2.000 s | 649303 | `a9f2f8a0d45b3513…` | pass |
| separate | 2 | 60 | 2.000 s | 654535 | `a9f2f8a0d45b3513…` | pass |
| control | 0 | 60 | 2.000 s | 612125 | `a9f2f8a0d45b3513…` | pass |
| control | 1 | 60 | 2.000 s | 732038 | `a9f2f8a0d45b3513…` | pass |
| control | 2 | 60 | 2.000 s | 748019 | `a9f2f8a0d45b3513…` | pass |

| Variant | Concatenated | Frames | Duration | moov before mdat | Full decode |
| --- | --- | --- | --- | --- | --- |
| separate | 0+1+2 | 180 | 6.000 s | yes | pass |
| separate | 0+2 | 120 | 4.000 s | yes | pass |
| control | 0+1+2 | 180 | 6.000 s | yes | pass |
| control | 0+2 | 120 | 4.000 s | yes | pass |

SPS/PPS across the three separate encoder instances: **identical** — cross-session resume by Annex-B concatenation is allowed, which is what the render worker does.
Each segment also remuxes and decodes alone, and the 0+2 concatenation yields exactly 120 frames and 4.000 s, proving every segment begins with an independent IDR.

## Phase 8 — Encoder probe, audio mix and 60-second exports (G8.1–G8.4)

- Date: 2026-12-14 (jobs 19:07–20:46 UTC)
- Commits: `0aa8c39` (audio engine/assets/schemas), `defd718` (API), `c3e0c33` (worker), `8b1eeb3` (web); this commit records the results
- Machine: Intel(R) Core(TM) i5-6300U CPU @ 2.40GHz, 15.9 GiB RAM (19.69 GB free on D: before verification)
- OS: win32 x64, Node v22.12.0, FFmpeg 8.0.1-essentials_build-www.gyan.dev
- Browser/GPU: Playwright Chromium, ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)
- Race/run: `Phase 8 Probe` (6 marbles, LAST_STANDING, TIME_LIMIT, 3600 ticks, 0 eliminations), run `cmxnmi7xv0007eovhc750bt0b`
- Command: render jobs queued through `POST /api/races/:raceId/render-jobs` with audio `music=true, sfx=true, musicVolume=0.55, sfxVolume=0.8, ducking=true` and all overlays enabled, except the disk-floor guard job (`RENDER_MIN_FREE_GB=0`, `RENDER_DISK_FLOOR_GB=1000`, `RENDER_DISK_CHECK_SECONDS=2`)

### G8.1 Encoder functional test and throughput

The worker probes `h264_qsv → h264_mf → libx264` with a 30-frame functional encode and logs the
first verified encoder. `h264_qsv` passed every run and was chosen; no MF or libx264 fallback was
needed. Speeds varied with concurrent host load and are recorded as measured per job:

| Job | Preset geometry | Test frames | Test time | Test speed |
| --- | --- | --- | --- | --- |
| `cmxnna08c000keovhv8zxbhys` | 1280×720@30 | 30 | 17,626 ms | 1.7 fps (heavy host load) |
| `cmxnpwdhd000seovh01nwzyit` | 1280×720@30 | 30 | 1,138 ms | 26.4 fps |
| `cmxnpze23000ueovhi37fwxmq` | 1280×720@30 | 30 | 967 ms | 31.0 fps |
| `cmxnndoyp000meovhk8jqpbkw` | 1920×1080@60 | 30 | 6,834 ms | 4.4 fps |
| `cmxnpsmsu000reovhw07u3983` | 1920×1080@60 | 30 | 1,286 ms | 23.3 fps |
| `cmxnpfqk2000peovh9qkczrx0` | 1080×1920@60 | 30 | 2,347 ms | 12.8 fps |
| `cmxnqsm62000veovh08gkt735` (muted) | 1280×720@30 | 30 | 1,125 ms | 26.7 fps |

All probes reported `30/30 frames yuv420p`. Sustained capture throughput (docs/08 §8.1.2 gates:
Draft ≥ 8 fps, Final ≥ 2 fps): Draft 60 s 39.6 fps (25.2 ms/frame), Final 1080p60 landscape
22.4 fps (44.6 ms/frame), Final Shorts 1080×1920 21.4 fps (46.7 ms/frame). Final 1080p60 passes
its experimental gate on this machine.

### Exports and validation (G8.2, G8.4)

| Job | Preset / output | Frames | Duration | Bytes | SHA-256 | Streams / audio | Capture | Audio mix |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `cmxnna08c000keovhv8zxbhys` | DRAFT 1280×720@30 | 240 | 8.000 s | 1,483,464 | `6860d0ccab7f4840a6202a7f4a1d830439db96838f2e132ee6cfb6995ad4685c` | 2: H.264 High/yuv420p + AAC-LC 48 kHz stereo start 0.000 s, 8.000 s | 8.08 s (29.7 fps) | 4,751 ms |
| `cmxnpwdhd000seovh01nwzyit` | DRAFT 1280×720@30 | 1,800 | 60.000 s | 20,408,136 | `c36ef54cf0445b687c3531c430924d8afd656e8c5218224db622760ed90706a3` | 2: H.264 High/yuv420p + AAC-LC 48 kHz stereo start 0.000 s, 60.000 s | 45.45 s (39.6 fps) | 5,807 ms |
| `cmxnndoyp000meovhk8jqpbkw` | FINAL 1920×1080@60 | 3,600 | 60.002 s | 57,095,709 | `407fc6db04b89a55bc8780b84c0b6a05e0e8d1ec722e086f436ee6fea5bbe101` | 2: H.264 High/yuv420p 60/1 + AAC-LC 48 kHz stereo start 0.000 s, 60.000 s | 160.51 s (22.4 fps) | 6,295 ms |
| `cmxnpfqk2000peovh9qkczrx0` | SHORTS 1080×1920@60 | 3,600 | 60.002 s | 53,710,810 | `0b59b2971ea6684a3e432173ab8342f1042a78f0543df9c3700302caee3631d2` | 2: H.264 High/yuv420p 60/1 + AAC-LC 48 kHz stereo start 0.000 s, 60.000 s | 168.00 s (21.4 fps) | 6,071 ms |
| `cmxnqsm62000veovh08gkt735` (muted) | DRAFT 1280×720@30 | 240 | 8.000 s | 1,341,236 | `001eff8703da18f72d8f56795975ff8c2f8f1782fe4a734f585c1eb1ea3f9184` | 1: H.264 High/yuv420p 30/1, no audio stream (`-an`) | 6.98 s (34.4 fps) | none |

Every export passed `validateExport`: exactly 2 streams (one video, one audio), codec/profile,
geometry, FPS, frame count, duration within one frame, audio start within 20 ms, audio duration
within 50 ms, full decode exit 0, and `moov` before `mdat`. Independent checks on the two 60 s
exports confirmed top-level box order `ftyp` (0, 32 B) → `moov` (32, 58,863 B / 58,723 B) → `free`
→ `mdat`, `ffprobe -count_frames` agreement, a clean full `ffmpeg -f null` decode, and SHA-256
matching the stored export record. The 60 s audio WAV mixes for both orientations are identical:
11,520,078 bytes, SHA-256 `c90e71cc092108e5aa6a76f41eeab00add58096a19a1823105453b6c8468c2d3`.
The muted DRAFT job (`music=false, sfx=false`) logged `Music and SFX are muted; the export will
have no audio stream`, no mix was built, and the export validated as exactly one video stream
with no audio stream. Independent `ffprobe` confirmed a single 1280×720@30 H.264/yuv420p stream
with 240 frames and 8.000 s, full decode exited 0, top-level boxes were `ftyp` → `moov` →
`free` → `mdat`, and SHA-256 matched the export record.

Audio loudness, measured with `ffmpeg -af ebur128=peak=true` on the decoded AAC streams of both
60 s exports: integrated **−14.6 LUFS** (target −14), loudness range **5.0 LU**, true peak
**−0.8 dBFS** after AAC encoding. The filter graph applies `loudnorm=I=-14:TP=-1.5:LRA=11`; the
measured true peak exceeds −1.5 dBTP because of lossy AAC codec overshoot. Recorded as measured.

Manual playback/frame spot-checks (frames extracted from the two 60 s exports at t=0.5, 2.0, 8.0,
30.0, 55.0, 58.5 s; Shorts at 8.0, 55.0, 58.5 s): intro card with race/project title, six
marbles and `GET READY 3` → `GET READY 1`; live phase with title header, LIVE indicator, LIVE
ORDER leaderboard, marble labels, camera caption (`OVERHEAD`, `CINEMATIC CLOSE`) and timeline;
final card `FINAL RESULTS` listing United States as `US - WINNER` and `THANKS FOR WATCHING` in
both 16:9 and 9:16 layouts. The Probe race has 0 eliminations, so elimination announcements were
not triggered in this export and remain covered by render overlay unit tests.

### G8.3 Click-cue fixture and preview alignment

`pnpm verify:audio` (exit 0): 12 cues at ticks `30, 180, 360, 540, 750, 900, 1200, 1500, 1800,
2400, 3000, 3300` over 60 s; decoded 2,880,512 frames (60.010667 s), duration delta **+0.010667 s**
(limit 0.05 s), peak sample 27,534; **max cue offset 0.000 ms** across all 12 probes (limit 40 ms).

Preview alignment: `buildPreviewSchedule` is a projection of the same `buildAudioTimeline` the
worker mixes. For the 60 s Probe job, the preview schedule matched the worker manifest exactly —
60 s, 3 beds (`intro:music-intro-drift` 0–3 s, `race:music-race-drive` 3–54 s,
`outro:music-outro-calm` 54–60 s, fade-in/out and gain 0.55), 6 cues (countdown at 0/1/2 s, go at
3 s, winner and celebration at 59.983333 s = sample 2,879,200) and 2 duck windows. Preview click
cues for the fixture schedule occur at the expected samples and decoded at 0.000 ms offset in
the exported fixture (`preview-sync.json` and `click-cue.json` artifacts under the git-ignored
`test-results/` tree).

### Cancellation and disk guard with audio enabled

- Cancellation: job `cmxnpsmsu000reovhw07u3983` (FINAL, audio enabled) was cancelled during
  capture at ~36% progress. `CANCELLING → CANCELLED` completed in ~1.1 s; the render page closed
  59 ms after the cancel request. No export file remained, no segments/audio/probe temporary
  files remained (only the persistent `job.log`/`worker.log`), and no Chromium or FFmpeg process
  was left for the job.
- Disk guard: `pnpm check:disk` reported 19.69 GB free of 85.9 GB (≥ 8 GB required, passes). Job
  `cmxnpze23000ueovhi37fwxmq` (DRAFT, audio enabled) ran with `RENDER_MIN_FREE_GB=0` so preflight
  required `1.5 ×` the audio-inclusive peak (126,126,000 bytes for 60 s Draft) and passed; the
  forced `RENDER_DISK_FLOOR_GB=1000` then logged free space 19.67 GB below the 1000 GB floor and
  stopped at the segment boundary with `DISK_LOW`. The job ended `FAILED`, temporary capture/
  audio/probe files were removed and no export existed. Unit tests in
  `apps/render-worker/src/disk.test.ts` verify that the peak estimate adds the 192 kb/s WAV when
  audio is enabled and that `DISK_LOW` is raised.

### Gates

`pnpm typecheck` (exit 0), `pnpm lint` (exit 0), `pnpm format:check` (exit 0), `pnpm build`
(exit 0), `pnpm test` (exit 0; 31 files, 277 tests) and `pnpm test:e2e` (exit 0; 11 tests passed
in 3.2 m) passed with real exit codes captured.
