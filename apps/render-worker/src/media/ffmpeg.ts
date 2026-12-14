import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { runProcess, spawnLoggedProcess, type LoggedProcess } from "../process.js";

const require = createRequire(import.meta.url);

export type EncoderName = "h264_qsv" | "h264_mf" | "libx264";

export interface EncoderSelection {
  name: EncoderName;
  /** Human-readable verification result stored in the job manifest. */
  verification: string;
  qualityArgs: readonly string[];
}

export interface MediaProbe {
  codecName: string;
  profile: string | null;
  pixFmt: string | null;
  width: number;
  height: number;
  avgFrameRate: number;
  rFrameRate: number;
  nbReadFrames: number | null;
  durationSec: number | null;
}

export interface ExportValidation {
  bytes: number;
  sha256: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  profile: string;
  pixFmt: string;
  moovOffset: number;
  mdatOffset: number;
}

export interface SegmentProbe {
  frameCount: number;
  width: number;
  height: number;
  pixFmt: string;
  durationSec: number;
  bytes: number;
  sha256: string;
}

export class MediaError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MediaError";
  }
}

function parseFps(value: string | undefined): number {
  if (!value) {
    return 0;
  }
  const [numerator, denominator] = value.split("/");
  const top = Number(numerator);
  const bottom = Number(denominator ?? "1");
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom === 0) {
    return Number(value) || 0;
  }
  return top / bottom;
}

export async function resolveFfprobe(configured: string): Promise<string> {
  const check = await runProcess(configured, ["-version"], { timeoutMs: 10_000 }).catch(() => null);
  if (check?.code === 0) {
    return configured;
  }
  if (configured !== "ffprobe") {
    throw new MediaError(
      "FFPROBE_INVALID",
      `FFPROBE_PATH "${configured}" could not be executed. Install FFmpeg or correct the path.`,
    );
  }
  let bundled: string | null = null;
  try {
    const resolved = require("ffprobe-static") as { path?: string };
    bundled = resolved.path ?? null;
  } catch {
    bundled = null;
  }
  if (bundled) {
    const bundledCheck = await runProcess(bundled, ["-version"], { timeoutMs: 10_000 }).catch(
      () => null,
    );
    if (bundledCheck?.code === 0) {
      return bundled;
    }
  }
  throw new MediaError(
    "FFPROBE_MISSING",
    "ffprobe was not found. Install FFmpeg (which includes ffprobe) or set FFPROBE_PATH.",
  );
}

export async function probeFfmpegVersion(ffmpegPath: string): Promise<string> {
  const result = await runProcess(ffmpegPath, ["-version"], { timeoutMs: 10_000 }).catch(
    () => null,
  );
  if (!result || result.code !== 0) {
    throw new MediaError(
      "FFMPEG_MISSING",
      `FFmpeg could not be executed from "${ffmpegPath}". Install FFmpeg or set FFMPEG_PATH.`,
    );
  }
  return result.stdout.split("\n")[0]?.trim() ?? "ffmpeg";
}

export async function listEncoders(ffmpegPath: string): Promise<Set<string>> {
  const result = await runProcess(ffmpegPath, ["-hide_banner", "-encoders"], {
    timeoutMs: 15_000,
  });
  if (result.code !== 0) {
    throw new MediaError("FFMPEG_PROBE_FAILED", "ffmpeg -encoders failed");
  }
  const names = new Set<string>();
  for (const line of result.stdout.split("\n")) {
    const match = /^\s*[VAS.]{6}\s+(\S+)/.exec(line);
    if (match?.[1]) {
      names.add(match[1]);
    }
  }
  return names;
}

const ENCODER_QUALITY: Readonly<Record<EncoderName, readonly string[]>> = {
  h264_qsv: ["-global_quality", "22", "-look_ahead", "0"],
  h264_mf: ["-b:v", "8M"],
  libx264: ["-preset", "veryfast", "-crf", "20"],
};

async function testEncoder(
  ffmpegPath: string,
  ffprobePath: string,
  encoder: EncoderName,
  workingDir: string,
  width: number,
  height: number,
  fps: number,
): Promise<string | null> {
  const target = path.join(workingDir, `probe-${encoder}.mp4`);
  const args = [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${width}x${height}:rate=${fps}`,
    "-frames:v",
    "30",
    "-c:v",
    encoder,
    ...ENCODER_QUALITY[encoder],
    "-pix_fmt",
    "yuv420p",
    target,
  ];
  const result = await runProcess(ffmpegPath, args, { timeoutMs: 20_000 }).catch(() => null);
  if (!result || result.code !== 0) {
    return null;
  }
  const probe = await probeMedia(ffprobePath, target, true).catch(() => null);
  if (
    !probe ||
    probe.nbReadFrames !== 30 ||
    probe.width !== width ||
    probe.height !== height ||
    probe.pixFmt !== "yuv420p"
  ) {
    return null;
  }
  return `${encoder}: 30/30 frames ${width}x${height} ${probe.pixFmt} at ${new Date().toISOString()}`;
}

/**
 * Selects and functionally verifies one encoder. A pinned encoder never falls
 * back; `auto` follows the documented QSV → MF → libx264 chain.
 */
export async function selectEncoder(options: {
  ffmpegPath: string;
  ffprobePath: string;
  preference: "auto" | EncoderName;
  workingDir: string;
  width: number;
  height: number;
  fps: number;
  log: (line: string) => void;
}): Promise<EncoderSelection> {
  const available = await listEncoders(options.ffmpegPath);
  const chain: EncoderName[] =
    options.preference === "auto" ? ["h264_qsv", "h264_mf", "libx264"] : [options.preference];
  for (const encoder of chain) {
    if (!available.has(encoder)) {
      options.log(`Encoder ${encoder} is not listed by ffmpeg -encoders`);
      if (options.preference !== "auto") {
        throw new MediaError(
          "ENCODER_UNAVAILABLE",
          `FFMPEG_ENCODER=${encoder} is not available in this FFmpeg build`,
        );
      }
      continue;
    }
    const verification = await testEncoder(
      options.ffmpegPath,
      options.ffprobePath,
      encoder,
      options.workingDir,
      options.width,
      options.height,
      options.fps,
    );
    if (verification) {
      options.log(`Encoder verified: ${verification}`);
      return { name: encoder, verification, qualityArgs: ENCODER_QUALITY[encoder] };
    }
    options.log(`Encoder ${encoder} failed its functional test`);
    if (options.preference !== "auto") {
      throw new MediaError(
        "ENCODER_TEST_FAILED",
        `FFMPEG_ENCODER=${encoder} failed the 30-frame functional test`,
      );
    }
  }
  throw new MediaError(
    "ENCODER_UNAVAILABLE",
    "No H.264 encoder passed the functional test; install libx264 or fix the FFmpeg build",
  );
}

export async function probeMedia(
  ffprobePath: string,
  file: string,
  countFrames: boolean,
): Promise<MediaProbe> {
  const args = [
    "-v",
    "error",
    ...(countFrames ? ["-count_frames"] : []),
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name,profile,pix_fmt,width,height,avg_frame_rate,r_frame_rate,nb_read_frames,duration",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    file,
  ];
  const result = await runProcess(ffprobePath, args, { timeoutMs: 60_000 });
  if (result.code !== 0) {
    throw new MediaError(
      "PROBE_FAILED",
      `ffprobe failed for ${path.basename(file)}: ${result.stderr.trim() || "no output"}`,
    );
  }
  let parsed: {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
  } catch {
    throw new MediaError("PROBE_FAILED", "ffprobe returned invalid JSON");
  }
  const stream = parsed.streams?.[0];
  if (!stream) {
    throw new MediaError("PROBE_FAILED", `No video stream found in ${path.basename(file)}`);
  }
  const formatDuration = Number(parsed.format?.duration);
  const streamDuration = Number(stream.duration);
  return {
    codecName: String(stream.codec_name ?? ""),
    profile: typeof stream.profile === "string" ? stream.profile : null,
    pixFmt: typeof stream.pix_fmt === "string" ? stream.pix_fmt : null,
    width: Number(stream.width ?? 0),
    height: Number(stream.height ?? 0),
    avgFrameRate: parseFps(String(stream.avg_frame_rate ?? "")),
    rFrameRate: parseFps(String(stream.r_frame_rate ?? "")),
    nbReadFrames: stream.nb_read_frames !== undefined ? Number(stream.nb_read_frames) : null,
    durationSec: Number.isFinite(streamDuration)
      ? streamDuration
      : Number.isFinite(formatDuration)
        ? formatDuration
        : null,
  };
}

/** One FFmpeg process that turns JPEG frames into a numbered MPEG-TS segment. */
export class JpegSegmentEncoder {
  private readonly process: LoggedProcess;
  private readonly target: string;
  private failure: Error | null = null;

  constructor(options: {
    ffmpegPath: string;
    encoder: EncoderSelection;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
    segmentIndex: number;
    segmentSeconds: number;
    target: string;
    log: (line: string) => void;
  }) {
    this.target = options.target;
    const offset = (options.segmentIndex * options.segmentSeconds).toFixed(6);
    const args = [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-f",
      "image2pipe",
      "-framerate",
      String(options.fps),
      "-i",
      "pipe:0",
      "-c:v",
      options.encoder.name,
      ...options.encoder.qualityArgs,
      "-b:v",
      String(options.bitrate),
      "-maxrate",
      String(Math.round(options.bitrate * 1.5)),
      "-bufsize",
      String(Math.round(options.bitrate * 2)),
      "-pix_fmt",
      "yuv420p",
      "-g",
      String(options.fps * 2),
      "-fps_mode",
      "cfr",
      "-output_ts_offset",
      offset,
      "-f",
      "mpegts",
      options.target,
    ];
    this.process = spawnLoggedProcess(options.ffmpegPath, args, {
      onStderr: (line) => options.log(`ffmpeg[segment ${options.segmentIndex}]: ${line}`),
    });
    this.process.done.catch((error: unknown) => {
      this.failure = error instanceof Error ? error : new Error(String(error));
    });
  }

  get childPid(): number | undefined {
    return this.process.child.pid;
  }

  get stdin(): NodeJS.WritableStream {
    return this.process.child.stdin;
  }

  async writeFrame(frame: Buffer): Promise<void> {
    if (this.failure) {
      throw this.failure;
    }
    const accepted = this.process.child.stdin.write(frame);
    if (!accepted) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = (): void => {
          cleanup();
          resolve();
        };
        const onError = (error: Error): void => {
          cleanup();
          reject(error);
        };
        const cleanup = (): void => {
          this.process.child.stdin.off("drain", onDrain);
          this.process.child.stdin.off("error", onError);
        };
        this.process.child.stdin.once("drain", onDrain);
        this.process.child.stdin.once("error", onError);
      });
    }
  }

  async finish(): Promise<void> {
    this.process.child.stdin.end();
    const result = await this.process.done;
    if (this.failure) {
      throw this.failure;
    }
    if (result.code !== 0) {
      throw new MediaError(
        "ENCODER_FAILED",
        `FFmpeg segment ${path.basename(this.target)} exited with code ${result.code}`,
      );
    }
  }

  async abort(): Promise<void> {
    this.process.child.stdin.destroy();
    await this.process.kill();
  }
}

export async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

export async function probeSegment(
  ffprobePath: string,
  file: string,
  expectedFrames: number,
  width: number,
  height: number,
): Promise<SegmentProbe> {
  const probe = await probeMedia(ffprobePath, file, true);
  const frameCount = probe.nbReadFrames ?? 0;
  if (frameCount !== expectedFrames) {
    throw new MediaError(
      "SEGMENT_FRAME_MISMATCH",
      `Segment ${path.basename(file)} has ${frameCount} frames; expected ${expectedFrames}`,
    );
  }
  if (probe.width !== width || probe.height !== height) {
    throw new MediaError(
      "SEGMENT_GEOMETRY_MISMATCH",
      `Segment ${path.basename(file)} is ${probe.width}x${probe.height}; expected ${width}x${height}`,
    );
  }
  if (probe.pixFmt !== "yuv420p") {
    throw new MediaError(
      "SEGMENT_PIXEL_FORMAT",
      `Segment ${path.basename(file)} is ${probe.pixFmt}; expected yuv420p`,
    );
  }
  const info = await stat(file);
  return {
    frameCount,
    width: probe.width,
    height: probe.height,
    pixFmt: probe.pixFmt ?? "",
    durationSec: probe.durationSec ?? frameCount / Math.max(1, probe.rFrameRate),
    bytes: info.size,
    sha256: await hashFile(file),
  };
}

function concatLine(file: string): string {
  return `file '${file.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
}

export async function concatTsToMp4(options: {
  ffmpegPath: string;
  segments: readonly string[];
  listFile: string;
  output: string;
  log: (line: string) => void;
}): Promise<void> {
  await writeFile(options.listFile, `${options.segments.map(concatLine).join("\n")}\n`, "utf8");
  const args = [
    "-hide_banner",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    options.listFile,
    "-map",
    "0:v:0",
    "-an",
    "-c:v",
    "copy",
    "-tag:v",
    "avc1",
    "-movflags",
    "+faststart",
    options.output,
  ];
  const result = await runProcess(options.ffmpegPath, args, { timeoutMs: 120_000 });
  if (result.code !== 0) {
    throw new MediaError(
      "REMUX_FAILED",
      `Remuxing the TS segments failed: ${result.stderr.trim().slice(-2000) || "no output"}`,
    );
  }
  options.log(`Remuxed ${options.segments.length} TS segments to ${path.basename(options.output)}`);
}

/** Concatenates raw Annex-B segments and copies the video bitstream into MP4. */
export async function concatAnnexBToMp4(options: {
  ffmpegPath: string;
  segments: readonly string[];
  combinedFile: string;
  output: string;
  fps: number;
  log: (line: string) => void;
}): Promise<void> {
  const handle = await open(options.combinedFile, "w");
  try {
    for (const segment of options.segments) {
      for await (const chunk of createReadStream(segment)) {
        await handle.write(chunk as Buffer);
      }
    }
  } finally {
    await handle.close();
  }
  const args = [
    "-hide_banner",
    "-y",
    "-f",
    "h264",
    "-framerate",
    String(options.fps),
    "-i",
    options.combinedFile,
    "-map",
    "0:v:0",
    "-an",
    "-c:v",
    "copy",
    "-tag:v",
    "avc1",
    "-movflags",
    "+faststart",
    options.output,
  ];
  const result = await runProcess(options.ffmpegPath, args, { timeoutMs: 120_000 });
  if (result.code !== 0) {
    throw new MediaError(
      "REMUX_FAILED",
      `Remuxing the H.264 segments failed: ${result.stderr.trim().slice(-2000) || "no output"}`,
    );
  }
  options.log(
    `Remuxed ${options.segments.length} Annex-B segments to ${path.basename(options.output)}`,
  );
}

/**
 * Extracts SPS/PPS NAL units from an Annex-B access unit and returns their
 * SHA-256. Segments are concatenated only when this hash matches.
 */
export function annexBParameterSetHash(chunk: Buffer): string | null {
  const hash = createHash("sha256");
  let found = false;
  let offset = 0;
  while (offset < chunk.byteLength - 3) {
    const long =
      chunk[offset] === 0 &&
      chunk[offset + 1] === 0 &&
      chunk[offset + 2] === 0 &&
      chunk[offset + 3] === 1;
    const short =
      !long && chunk[offset] === 0 && chunk[offset + 1] === 0 && chunk[offset + 2] === 1;
    if (!long && !short) {
      offset += 1;
      continue;
    }
    const headerOffset = offset + (long ? 4 : 3);
    if (headerOffset >= chunk.byteLength) {
      break;
    }
    // Hash exactly one NAL unit, from its start code to the byte before the
    // next start code. Parameter sets are only a few bytes long, so a fixed
    // window would run into the following slice data and make two keyframes
    // with identical SPS/PPS hash differently.
    let end = chunk.byteLength;
    for (let cursor = headerOffset + 1; cursor < chunk.byteLength - 3; cursor += 1) {
      const nextLong =
        chunk[cursor] === 0 &&
        chunk[cursor + 1] === 0 &&
        chunk[cursor + 2] === 0 &&
        chunk[cursor + 3] === 1;
      const nextShort =
        !nextLong && chunk[cursor] === 0 && chunk[cursor + 1] === 0 && chunk[cursor + 2] === 1;
      if (nextLong || nextShort) {
        end = cursor;
        break;
      }
    }
    const nalType = chunk[headerOffset]! & 0x1f;
    if (nalType === 7 || nalType === 8) {
      hash.update(chunk.subarray(offset, end));
      found = true;
    }
    offset = end;
  }
  return found ? hash.digest("hex") : null;
}

export function isAnnexB(chunk: Buffer): boolean {
  for (let offset = 0; offset < chunk.byteLength - 3; offset += 1) {
    if (
      (chunk[offset] === 0 && chunk[offset + 1] === 0 && chunk[offset + 2] === 1) ||
      (chunk[offset] === 0 &&
        chunk[offset + 1] === 0 &&
        chunk[offset + 2] === 0 &&
        chunk[offset + 3] === 1)
    ) {
      return true;
    }
  }
  return false;
}

/** True when the access unit contains an IDR slice (NAL type 5). */
export function annexBHasIdr(chunk: Buffer): boolean {
  for (let offset = 0; offset < chunk.byteLength - 3; offset += 1) {
    const long =
      chunk[offset] === 0 &&
      chunk[offset + 1] === 0 &&
      chunk[offset + 2] === 0 &&
      chunk[offset + 3] === 1;
    const short =
      !long && chunk[offset] === 0 && chunk[offset + 1] === 0 && chunk[offset + 2] === 1;
    if (!long && !short) {
      continue;
    }
    const headerOffset = offset + (long ? 4 : 3);
    if (headerOffset < chunk.byteLength && (chunk[headerOffset]! & 0x1f) === 5) {
      return true;
    }
    offset = headerOffset;
  }
  return false;
}

export async function validateExport(options: {
  ffprobePath: string;
  ffmpegPath: string;
  file: string;
  expectedFrames: number;
  width: number;
  height: number;
  fps: number;
}): Promise<ExportValidation> {
  const probe = await probeMedia(options.ffprobePath, options.file, true);
  if (probe.codecName !== "h264") {
    throw new MediaError("EXPORT_CODEC", `Export codec is ${probe.codecName}; expected h264`);
  }
  const profile = probe.profile ?? "";
  if (!/^(Baseline|Main|High)$/i.test(profile) || /10|4:2:2|4:4:4/i.test(profile)) {
    throw new MediaError(
      "EXPORT_PROFILE",
      `Export profile "${profile}" is not an MP4-compatible 8-bit H.264 profile`,
    );
  }
  if (probe.pixFmt !== "yuv420p") {
    throw new MediaError("EXPORT_PIXEL_FORMAT", `Export pixel format is ${probe.pixFmt}`);
  }
  if (probe.width !== options.width || probe.height !== options.height) {
    throw new MediaError(
      "EXPORT_GEOMETRY",
      `Export is ${probe.width}x${probe.height}; expected ${options.width}x${options.height}`,
    );
  }
  if (
    Math.abs(probe.avgFrameRate - options.fps) > 0.01 ||
    Math.abs(probe.rFrameRate - options.fps) > 0.01
  ) {
    throw new MediaError(
      "EXPORT_FPS",
      `Export frame rates are ${probe.avgFrameRate}/${probe.rFrameRate}; expected ${options.fps}`,
    );
  }
  if (probe.nbReadFrames !== options.expectedFrames) {
    throw new MediaError(
      "EXPORT_FRAME_MISMATCH",
      `Export has ${probe.nbReadFrames ?? 0} frames; expected ${options.expectedFrames}`,
    );
  }
  const expectedDuration = options.expectedFrames / options.fps;
  const duration = probe.durationSec ?? 0;
  if (Math.abs(duration - expectedDuration) > 2 / options.fps) {
    throw new MediaError(
      "EXPORT_DURATION",
      `Export duration ${duration.toFixed(3)} s differs from ${expectedDuration.toFixed(3)} s by more than one frame`,
    );
  }

  const decode = await runProcess(
    options.ffmpegPath,
    ["-v", "error", "-i", options.file, "-map", "0:v:0", "-f", "null", "-"],
    { timeoutMs: 300_000 },
  );
  if (decode.code !== 0 || decode.stderr.trim().length > 0) {
    throw new MediaError(
      "EXPORT_DECODE",
      `Full decode failed: ${decode.stderr.trim().slice(-2000) || `exit ${decode.code}`}`,
    );
  }

  const boxes = await topLevelBoxes(options.file);
  if (boxes.moovOffset === null || boxes.mdatOffset === null) {
    throw new MediaError("EXPORT_CONTAINER", "Export is missing a moov or mdat box");
  }
  if (boxes.moovOffset > boxes.mdatOffset) {
    throw new MediaError("EXPORT_FASTSTART", "moov appears after mdat; fast start is not enabled");
  }

  const info = await stat(options.file);
  if (info.size <= 0) {
    throw new MediaError("EXPORT_EMPTY", "Export file is empty");
  }
  return {
    bytes: info.size,
    sha256: await hashFile(options.file),
    durationSec: duration,
    width: probe.width,
    height: probe.height,
    fps: Math.round(probe.rFrameRate),
    codec: probe.codecName,
    profile,
    pixFmt: probe.pixFmt ?? "",
    moovOffset: boxes.moovOffset,
    mdatOffset: boxes.mdatOffset,
  };
}

/** Reads top-level MP4 box offsets without loading the file into memory. */
export async function topLevelBoxes(
  file: string,
): Promise<{ moovOffset: number | null; mdatOffset: number | null }> {
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    let offset = 0;
    let moovOffset: number | null = null;
    let mdatOffset: number | null = null;
    const header = Buffer.alloc(16);
    let guard = 0;
    while (offset + 8 <= info.size && guard < 10_000) {
      guard += 1;
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) {
        break;
      }
      let size = header.readUInt32BE(0);
      const type = header.toString("latin1", 4, 8);
      let headerBytes = 8;
      if (size === 1) {
        if (bytesRead < 16) {
          break;
        }
        const large = header.readBigUInt64BE(8);
        size = Number(large);
        headerBytes = 16;
      } else if (size === 0) {
        size = info.size - offset;
      }
      if (size < headerBytes) {
        break;
      }
      if (type === "moov" && moovOffset === null) {
        moovOffset = offset;
      }
      if (type === "mdat" && mdatOffset === null) {
        mdatOffset = offset;
      }
      if (moovOffset !== null && mdatOffset !== null) {
        break;
      }
      offset += size;
    }
    return { moovOffset, mdatOffset };
  } finally {
    await handle.close();
  }
}

/** Reads a small prefix of a file; used to inspect the first H.264 access unit. */
export async function readPrefix(file: string, bytes: number): Promise<Buffer> {
  const buffer = Buffer.alloc(bytes);
  const handle = await open(file, "r");
  try {
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readJsonFile<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}
