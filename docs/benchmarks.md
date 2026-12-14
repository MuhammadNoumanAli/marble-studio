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
