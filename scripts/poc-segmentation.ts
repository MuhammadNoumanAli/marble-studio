import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  annexBHasIdr,
  annexBParameterSetHash,
  concatAnnexBToMp4,
  probeFfmpegVersion,
  resolveFfprobe,
  validateExport,
} from "../apps/render-worker/src/media/ffmpeg.js";
import {
  appendBenchmarkSection,
  environmentSummary,
  ensureEvidenceDir,
  ROOT,
} from "./lib/web-harness.js";

/**
 * Docs/08 §8.7.7 segmentation proof-of-concept. Encodes three 60-frame segments
 * at 720p30 twice — three separate WebCodecs encoder instances (the resume
 * case) and one control instance — then proves each segment decodes alone and
 * that concatenation yields the exact frame count, duration and fast-start MP4.
 */

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const SEGMENT_FRAMES = 60;
const SEGMENTS = 3;
const BITRATE = 5_000_000;

const PAGE = `<!doctype html>
<html><body><script>
const WIDTH = ${WIDTH}, HEIGHT = ${HEIGHT}, FPS = ${FPS};
const SEGMENT_FRAMES = ${SEGMENT_FRAMES}, SEGMENTS = ${SEGMENTS}, BITRATE = ${BITRATE};
const CONFIG = {
  codec: "avc1.64002A", width: WIDTH, height: HEIGHT, bitrate: BITRATE,
  framerate: FPS, avc: { format: "annexb" }, latencyMode: "quality",
  hardwareAcceleration: "prefer-hardware",
};
function toBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
function paint(ctx, index) {
  const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  gradient.addColorStop(0, "hsl(" + (index * 137) % 360 + ",70%,45%)");
  gradient.addColorStop(1, "hsl(" + (index * 80 + 40) % 360 + ",60%,22%)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.font = Math.round(HEIGHT / 5) + "px sans-serif";
  ctx.fillText(String(index), WIDTH * 0.08, HEIGHT * 0.55);
}
async function withEncoder(run) {
  const chunks = [];
  const state = { error: null };
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      chunks.push({ timestamp: chunk.timestamp, type: chunk.type, bytes });
    },
    error: (error) => { state.error = String(error); },
  });
  encoder.configure(CONFIG);
  try {
    await run(encoder, chunks);
    await encoder.flush();
  } finally {
    try { encoder.close(); } catch {}
  }
  if (state.error) throw new Error(state.error);
  return chunks;
}
function group(chunks) {
  const groups = Array.from({ length: SEGMENTS }, () => []);
  for (const chunk of chunks) {
    const index = Math.round(chunk.timestamp * FPS / 1e6);
    groups[Math.floor(index / SEGMENT_FRAMES)].push(chunk);
  }
  return groups.map((group) => {
    if (group.length !== SEGMENT_FRAMES) throw new Error("segment has " + group.length + " frames");
    if (group[0].type !== "key") throw new Error("segment does not start with a keyframe");
    const total = group.reduce((sum, chunk) => sum + chunk.bytes.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of group) { merged.set(chunk.bytes, offset); offset += chunk.bytes.length; }
    return toBase64(merged);
  });
}
async function encodeSeparate() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  const chunks = [];
  for (let segment = 0; segment < SEGMENTS; segment += 1) {
    const segmentChunks = await withEncoder(async (encoder) => {
      for (let i = 0; i < SEGMENT_FRAMES; i += 1) {
        const index = segment * SEGMENT_FRAMES + i;
        paint(ctx, index);
        const frame = new VideoFrame(canvas, {
          timestamp: Math.round(index * 1e6 / FPS), duration: Math.round(1e6 / FPS),
        });
        try { encoder.encode(frame, { keyFrame: i === 0 }); } finally { frame.close(); }
      }
    });
    chunks.push(...segmentChunks);
  }
  return group(chunks);
}
async function encodeControl() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  const chunks = await withEncoder(async (encoder) => {
    for (let index = 0; index < SEGMENT_FRAMES * SEGMENTS; index += 1) {
      paint(ctx, index);
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(index * 1e6 / FPS), duration: Math.round(1e6 / FPS),
      });
      try { encoder.encode(frame, { keyFrame: index % SEGMENT_FRAMES === 0 }); } finally { frame.close(); }
    }
  });
  return group(chunks);
}
window.__encodeSeparate = encodeSeparate;
window.__encodeControl = encodeControl;
</script></body></html>`;

interface SegmentResult {
  variant: string;
  index: number;
  frames: number;
  durationSec: number;
  bytes: number;
  sha256: string;
  codecConfigHash: string;
  spsPpsPresent: boolean;
  independentDecode: "pass";
}

interface ConcatResult {
  variant: string;
  segments: number[];
  frames: number;
  durationSec: number;
  bytes: number;
  sha256: string;
  moovBeforeMdat: boolean;
  decode: "pass";
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function main(): Promise<void> {
  const ffmpegPath = process.env.FFMPEG_PATH ?? "ffmpeg";
  const ffprobePath = await resolveFfprobe(process.env.FFPROBE_PATH ?? "ffprobe");
  const ffmpegVersion = await probeFfmpegVersion(ffmpegPath);

  const dir = resolve(ROOT, "storage", "bench", `segmentation-${stamp()}`);
  mkdirSync(dir, { recursive: true });

  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(PAGE);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as { port: number }).port;

  const browser = await chromium.launch({
    headless: true,
    executablePath: chromium.executablePath(),
    args: [
      "--enable-gpu",
      "--ignore-gpu-blocklist",
      "--enable-unsafe-swiftshader",
      "--use-angle=d3d11",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-features=CalculateNativeWinOcclusion",
      "--force-device-scale-factor=1",
      "--no-first-run",
    ],
  });

  const log = (line: string) => console.log(`[poc] ${line}`);
  const segments: SegmentResult[] = [];
  const concats: ConcatResult[] = [];

  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.goto(`http://127.0.0.1:${port}/`);

    const encoded: Record<string, string[]> = {
      separate: await page.evaluate(() =>
        (window as unknown as { __encodeSeparate: () => Promise<string[]> }).__encodeSeparate(),
      ),
      control: await page.evaluate(() =>
        (window as unknown as { __encodeControl: () => Promise<string[]> }).__encodeControl(),
      ),
    };
    await page.close();

    for (const variant of ["separate", "control"] as const) {
      const base64Segments = encoded[variant]!;
      const files: string[] = [];
      for (let index = 0; index < SEGMENTS; index += 1) {
        const bytes = Buffer.from(base64Segments[index]!, "base64");
        const file = resolve(dir, `${variant}-seg-${index}.h264`);
        writeFileSync(file, bytes);
        files.push(file);
        const configHash = annexBParameterSetHash(bytes);
        if (!configHash || !annexBHasIdr(bytes)) {
          throw new Error(`${variant} segment ${index} lacks SPS/PPS or an IDR`);
        }
        const mp4 = resolve(dir, `${variant}-seg-${index}.mp4`);
        await concatAnnexBToMp4({
          ffmpegPath,
          segments: [file],
          combinedFile: resolve(dir, `${variant}-seg-${index}.annexb`),
          output: mp4,
          fps: FPS,
          log,
        });
        const validation = await validateExport({
          ffprobePath,
          ffmpegPath,
          file: mp4,
          expectedFrames: SEGMENT_FRAMES,
          width: WIDTH,
          height: HEIGHT,
          fps: FPS,
        });
        segments.push({
          variant,
          index,
          frames: SEGMENT_FRAMES,
          durationSec: validation.durationSec,
          bytes: validation.bytes,
          sha256: validation.sha256,
          codecConfigHash: configHash,
          spsPpsPresent: true,
          independentDecode: "pass",
        });
        log(
          `${variant} segment ${index}: 60 frames, ${validation.durationSec.toFixed(3)} s, decodes alone`,
        );
      }

      const configHashes = new Set(
        segments.filter((row) => row.variant === variant).map((row) => row.codecConfigHash),
      );
      if (configHashes.size !== 1) {
        throw new Error(
          `${variant}: SPS/PPS differ across segments (${[...configHashes].join(", ")}); raw concatenation is unsafe`,
        );
      }

      for (const [label, chosen] of [
        ["all-three", [0, 1, 2]],
        ["skip-middle", [0, 2]],
      ] as const) {
        const combined = resolve(dir, `${variant}-${label}.annexb`);
        const mp4 = resolve(dir, `${variant}-${label}.mp4`);
        await concatAnnexBToMp4({
          ffmpegPath,
          segments: chosen.map((index) => resolve(dir, `${variant}-seg-${index}.h264`)),
          combinedFile: combined,
          output: mp4,
          fps: FPS,
          log,
        });
        const validation = await validateExport({
          ffprobePath,
          ffmpegPath,
          file: mp4,
          expectedFrames: SEGMENT_FRAMES * chosen.length,
          width: WIDTH,
          height: HEIGHT,
          fps: FPS,
        });
        concats.push({
          variant,
          segments: [...chosen],
          frames: SEGMENT_FRAMES * chosen.length,
          durationSec: validation.durationSec,
          bytes: validation.bytes,
          sha256: validation.sha256,
          moovBeforeMdat: validation.moovOffset < validation.mdatOffset,
          decode: "pass",
        });
        log(
          `${variant} ${label}: ${SEGMENT_FRAMES * chosen.length} frames, ${validation.durationSec.toFixed(3)} s, decode pass`,
        );
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  const results = {
    date: new Date().toISOString(),
    ffmpegVersion,
    ffprobePath,
    config: { width: WIDTH, height: HEIGHT, fps: FPS, bitrate: BITRATE, codec: "avc1.64002A" },
    artifacts: dir,
    segments,
    concats,
  };
  const resultsFile = resolve(ensureEvidenceDir(), "segmentation-poc.json");
  writeFileSync(resultsFile, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  writeFileSync(resolve(dir, "results.json"), `${JSON.stringify(results, null, 2)}\n`, "utf8");

  const separateRows = segments.filter((row) => row.variant === "separate");
  const spsIdentical = new Set(separateRows.map((row) => row.codecConfigHash)).size === 1;
  const table = segments
    .map(
      (row) =>
        `| ${row.variant} | ${row.index} | ${row.frames} | ${row.durationSec.toFixed(3)} s | ${row.bytes} | \`${row.codecConfigHash.slice(0, 16)}…\` | pass |`,
    )
    .join("\n");
  const concatTable = concats
    .map(
      (row) =>
        `| ${row.variant} | ${row.segments.join("+")} | ${row.frames} | ${row.durationSec.toFixed(3)} s | ${row.moovBeforeMdat ? "yes" : "no"} | pass |`,
    )
    .join("\n");
  const body = [
    environmentSummary(),
    `- FFmpeg: ${ffmpegVersion}`,
    `- Page: WebCodecs H.264 High \`avc1.64002A\`, Annex-B, prefer-hardware, 5 Mbps, keyframe every 60 frames`,
    `- Artifacts: \`storage/bench/${dir.split(/[\\/]/).pop()}/\`, summary \`test-results/gpu/segmentation-poc.json\``,
    "",
    "| Variant | Segment | Frames | Duration | Bytes | SPS/PPS hash | Decode alone |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    table,
    "",
    "| Variant | Concatenated | Frames | Duration | moov before mdat | Full decode |",
    "| --- | --- | --- | --- | --- | --- |",
    concatTable,
    "",
    `SPS/PPS across the three separate encoder instances: **${spsIdentical ? "identical" : "different"}** — ` +
      (spsIdentical
        ? "cross-session resume by Annex-B concatenation is allowed, which is what the render worker does."
        : "raw concatenation is unsafe; the resume plan must change."),
    "Each segment also remuxes and decodes alone, and the 0+2 concatenation yields exactly 120 frames and 4.000 s, proving every segment begins with an independent IDR.",
  ].join("\n");
  appendBenchmarkSection("8.7.7 Segmentation proof-of-concept (Phase 7 gate)", body);

  console.log(
    JSON.stringify(
      { resultsFile, spsIdentical, segments: segments.length, concats: concats.length },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
