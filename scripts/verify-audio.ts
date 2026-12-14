import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AUDIO_SAMPLE_RATE } from "@marble-studio/shared-types";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const AUDIO_ROOT = resolve(ROOT, "assets", "audio");
const OUTPUT_DIR = resolve(ROOT, "test-results", "audio");
const DURATION_TICKS = 3600;
const CUE_TICKS = [30, 180, 360, 540, 750, 900, 1200, 1500, 1800, 2400, 3000, 3300] as const;
const THRESHOLD = 2000;
const MAX_OFFSET_MS = 40;
const MAX_DURATION_DELTA_SEC = 0.05;

function run(command: string, args: string[], maxBuffer = 64 * 1024 * 1024) {
  const result = spawnSync(command, args, {
    encoding: "buffer",
    maxBuffer,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`${command} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} exited with ${result.status}: ${result.stderr?.toString("utf8").trim().slice(-2000) ?? ""}`,
    );
  }
  return result.stdout;
}

function findOnset(pcm: Buffer, expectedSample: number): number | null {
  const frames = Math.floor(pcm.length / 4);
  const window = Math.round(AUDIO_SAMPLE_RATE * 0.1);
  const start = Math.max(0, expectedSample - window);
  const end = Math.min(frames - 1, expectedSample + window);
  for (let frame = start; frame <= end; frame += 1) {
    const left = Math.abs(pcm.readInt16LE(frame * 4));
    const right = Math.abs(pcm.readInt16LE(frame * 4 + 2));
    if (Math.max(left, right) >= THRESHOLD) {
      return frame;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const { assetFileMap, buildClickTimeline, buildMixGraph, parseAudioManifest, renderMixArgs } =
    await import("../packages/audio-engine/src/index.ts");
  const manifest = parseAudioManifest(
    JSON.parse(readFileSync(resolve(AUDIO_ROOT, "manifest.json"), "utf8")),
  );
  const clickAsset = manifest.assets.find((asset) => asset.id === "sfx-click");
  if (!clickAsset) {
    throw new Error("Audio manifest has no sfx-click fixture asset");
  }
  const timeline = buildClickTimeline({
    durationTicks: DURATION_TICKS,
    cueTicks: CUE_TICKS,
    clickAsset,
  });
  const files = assetFileMap(timeline, manifest.assets, (asset) =>
    resolve(AUDIO_ROOT, ...asset.file.split("/")),
  );
  const graph = buildMixGraph(timeline, files);
  const workDir = mkdtempSync(resolve(tmpdir(), "marble-audio-verify-"));
  const outputDir = resolve(OUTPUT_DIR);
  mkdirSync(outputDir, { recursive: true });

  try {
    const wavPath = resolve(workDir, "click-mix.wav");
    run(FFMPEG, renderMixArgs(graph, wavPath));

    const fixturePath = resolve(outputDir, "click-cue-fixture.mp4");
    const durationSec = timeline.durationSec.toFixed(6);
    run(FFMPEG, [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=320x180:r=30:d=${durationSec}`,
      "-i",
      wavPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      String(AUDIO_SAMPLE_RATE),
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      "-shortest",
      fixturePath,
    ]);

    const pcm = run(FFMPEG, [
      "-hide_banner",
      "-v",
      "error",
      "-i",
      fixturePath,
      "-map",
      "0:a:0",
      "-f",
      "s16le",
      "-ac",
      "2",
      "-ar",
      String(AUDIO_SAMPLE_RATE),
      "-",
    ]);
    const decodedFrames = Math.floor(pcm.length / 4);
    const decodedDurationSec = decodedFrames / AUDIO_SAMPLE_RATE;
    const durationDeltaSec = decodedDurationSec - timeline.durationSec;
    let decodedPeak = 0;
    for (let offset = 0; offset + 4 <= pcm.length; offset += 4) {
      decodedPeak = Math.max(decodedPeak, Math.abs(pcm.readInt16LE(offset)));
    }

    const probes = timeline.cues.map((cue) => {
      const detected = findOnset(pcm, cue.startSample);
      const offsetSamples = detected === null ? null : detected - cue.startSample;
      return {
        tick: cue.tick,
        expectedSample: cue.startSample,
        expectedSec: Number(cue.startSec.toFixed(6)),
        detectedSample: detected,
        offsetMs:
          offsetSamples === null
            ? null
            : Number(((offsetSamples * 1000) / AUDIO_SAMPLE_RATE).toFixed(3)),
        pass:
          detected !== null &&
          Math.abs(offsetSamples ?? Infinity) / AUDIO_SAMPLE_RATE <= MAX_OFFSET_MS / 1000,
      };
    });
    const maxAbsOffsetMs = probes.reduce(
      (worst, probe) => Math.max(worst, Math.abs(probe.offsetMs ?? Infinity)),
      0,
    );
    const durationPass = Math.abs(durationDeltaSec) <= MAX_DURATION_DELTA_SEC;
    const offsetPass = probes.every((probe) => probe.pass);
    const result = {
      generatedAt: new Date().toISOString(),
      fixture: fixturePath,
      timeline: {
        durationTicks: DURATION_TICKS,
        durationSec: timeline.durationSec,
        sampleRate: timeline.sampleRate,
        cueCount: timeline.cues.length,
        cueTicks: [...CUE_TICKS],
      },
      measurement: {
        threshold: THRESHOLD,
        decodedFrames,
        decodedPeak,
        decodedDurationSec: Number(decodedDurationSec.toFixed(6)),
        durationDeltaSec: Number(durationDeltaSec.toFixed(6)),
        maxOffsetMs: Number(maxAbsOffsetMs.toFixed(3)),
        maxAllowedOffsetMs: MAX_OFFSET_MS,
        maxAllowedDurationDeltaSec: MAX_DURATION_DELTA_SEC,
      },
      probes,
      pass: offsetPass && durationPass,
    };
    const resultPath = resolve(outputDir, "click-cue.json");
    writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error("G8.3 click-cue fixture failed");
      process.exitCode = 1;
    } else {
      console.log(
        `G8.3 pass: ${probes.length} cues, max offset ${maxAbsOffsetMs.toFixed(3)} ms ≤ ${MAX_OFFSET_MS} ms, duration delta ${durationDeltaSec.toFixed(4)} s ≤ ${MAX_DURATION_DELTA_SEC} s`,
      );
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
