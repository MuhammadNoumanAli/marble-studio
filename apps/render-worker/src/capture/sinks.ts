import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { open, readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";
import type { SegmentRecord } from "../types.js";
import {
  JpegSegmentEncoder,
  MediaError,
  annexBHasIdr,
  annexBParameterSetHash,
  hashFile,
  isAnnexB,
  probeSegment,
  type EncoderSelection,
} from "../media/ffmpeg.js";

export type CaptureCodec = "jpeg" | "h264";

export interface SegmentSidecar {
  index: number;
  firstFrame: number;
  frameCount: number;
  bytes: number;
  sha256: string;
  codecConfigHash: string | null;
  firstPtsUs: number;
  file: string;
}

export interface SinkOptions {
  dir: string;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  expectedFrames: number;
  segmentFrames: number;
  segmentSeconds: number;
  ffmpegPath: string;
  ffprobePath: string;
  encoder: EncoderSelection | null;
  log: (line: string) => void;
  onSegment: (record: SegmentRecord) => void;
  /** Phase-based disk guard run before every new segment file (docs/08 §8.10). */
  beforeSegment?: () => Promise<void>;
}

export interface FrameSink {
  readonly codec: CaptureCodec;
  readonly records: SegmentRecord[];
  readonly nextFrame: number;
  write(frameIndex: number, payload: Buffer): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
  /** PID of the FFmpeg process writing the open segment, when there is one. */
  activeProcessPid(): number | null;
  /**
   * Requests a safe stop at the next segment boundary: the open segment is
   * closed and kept, no new segment starts, and the pending error is thrown.
   */
  stopAtBoundary(error: Error): void;
}

function segmentName(index: number, codec: CaptureCodec): string {
  return `seg-${String(index).padStart(5, "0")}.${codec === "jpeg" ? "ts" : "h264"}`;
}

function sidecarName(index: number): string {
  return `seg-${String(index).padStart(5, "0")}.json`;
}

function expectedSegmentFrames(options: {
  segmentFrames: number;
  expectedFrames: number;
  index: number;
}): number {
  return Math.min(
    options.segmentFrames,
    options.expectedFrames - options.index * options.segmentFrames,
  );
}

async function writeSidecar(file: string, record: SegmentSidecar): Promise<void> {
  const handle = await open(file, "w");
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function toRecord(record: SegmentSidecar, dir: string): SegmentRecord {
  return {
    index: record.index,
    firstFrame: record.firstFrame,
    frameCount: record.frameCount,
    bytes: record.bytes,
    sha256: record.sha256,
    codecConfigHash: record.codecConfigHash,
    firstPtsUs: record.firstPtsUs,
    path: path.join(dir, record.file),
  };
}

export interface ScanResult {
  records: SegmentRecord[];
  nextFrame: number;
  codec: CaptureCodec | null;
}

/**
 * Rebuilds the completed segment list from durable sidecars. A sidecar is
 * trusted only when its file exists, its size and SHA-256 match and its frame
 * range continues the previous segment. Everything from the first invalid
 * segment onward is deleted and rendered again.
 */
export async function scanSegments(
  dir: string,
  options: {
    expectedFrames: number;
    segmentFrames: number;
    log: (line: string) => void;
  },
): Promise<ScanResult> {
  const files = await readdir(dir).catch(() => [] as string[]);
  const sidecars = files.filter((name) => /^seg-\d{5}\.json$/.test(name)).sort();
  const records: SegmentRecord[] = [];
  let codec: CaptureCodec | null = null;
  let nextFrame = 0;
  let invalidFrom: number | null = null;

  for (const name of sidecars) {
    const index = Number(name.slice(4, 9));
    if (invalidFrom !== null) {
      break;
    }
    let sidecar: SegmentSidecar;
    try {
      sidecar = JSON.parse(await readFile(path.join(dir, name), "utf8")) as SegmentSidecar;
    } catch {
      invalidFrom = index;
      break;
    }
    const fileCodec: CaptureCodec | null = sidecar.file.endsWith(".ts")
      ? "jpeg"
      : sidecar.file.endsWith(".h264")
        ? "h264"
        : null;
    if (
      !fileCodec ||
      sidecar.index !== index ||
      sidecar.firstFrame !== nextFrame ||
      sidecar.frameCount !==
        expectedSegmentFrames({
          segmentFrames: options.segmentFrames,
          expectedFrames: options.expectedFrames,
          index,
        })
    ) {
      invalidFrom = index;
      break;
    }
    if (codec && codec !== fileCodec) {
      invalidFrom = index;
      break;
    }
    const file = path.join(dir, sidecar.file);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size !== sidecar.bytes) {
      invalidFrom = index;
      break;
    }
    if ((await hashFile(file)) !== sidecar.sha256) {
      invalidFrom = index;
      break;
    }
    if (
      fileCodec === "h264" &&
      records.length > 0 &&
      records[0]!.codecConfigHash !== sidecar.codecConfigHash
    ) {
      invalidFrom = index;
      break;
    }
    codec = fileCodec;
    records.push(toRecord(sidecar, dir));
    nextFrame += sidecar.frameCount;
  }

  if (invalidFrom !== null) {
    options.log(`Discarding segments from index ${invalidFrom}; they are incomplete or invalid`);
    for (const name of files) {
      const match = /^seg-(\d{5})\.(json|ts|h264)$/.exec(name);
      if (match && Number(match[1]) >= invalidFrom) {
        await unlink(path.join(dir, name)).catch(() => undefined);
      }
    }
    return scanSegments(dir, options);
  }

  // Stray segment files without a sidecar are never trusted.
  for (const name of files) {
    const match = /^seg-(\d{5})\.(ts|h264)$/.exec(name);
    if (match && !sidecars.includes(sidecarName(Number(match[1])))) {
      await unlink(path.join(dir, name)).catch(() => undefined);
    }
  }

  return { records, nextFrame, codec };
}

class JpegFrameSink implements FrameSink {
  readonly codec = "jpeg" as const;
  readonly records: SegmentRecord[];
  nextFrame: number;
  private encoder: JpegSegmentEncoder | null = null;
  private segmentIndex = -1;
  private segmentFrames = 0;
  private segmentTarget = "";
  private stopError: Error | null = null;

  constructor(
    private readonly options: SinkOptions,
    existing: SegmentRecord[],
    nextFrame: number,
  ) {
    if (!options.encoder) {
      throw new MediaError("ENCODER_UNAVAILABLE", "The JPEG path needs a verified encoder");
    }
    this.records = [...existing];
    this.nextFrame = nextFrame;
  }

  stopAtBoundary(error: Error): void {
    this.stopError ??= error;
  }

  async write(frameIndex: number, payload: Buffer): Promise<void> {
    if (frameIndex !== this.nextFrame) {
      throw new MediaError(
        "FRAME_ORDER",
        `Expected frame ${this.nextFrame} but received ${frameIndex}`,
      );
    }
    if (payload.byteLength < 4 || payload[0] !== 0xff || payload[1] !== 0xd8) {
      throw new MediaError("FRAME_FORMAT", `Frame ${frameIndex} is not a complete JPEG image`);
    }
    const index = Math.floor(frameIndex / this.options.segmentFrames);
    if (!this.encoder) {
      if (this.stopError) {
        throw this.stopError;
      }
      await this.options.beforeSegment?.();
      this.startSegment(index);
    }
    await this.encoder!.writeFrame(payload);
    this.segmentFrames += 1;
    this.nextFrame += 1;
    const expected = expectedSegmentFrames({
      segmentFrames: this.options.segmentFrames,
      expectedFrames: this.options.expectedFrames,
      index,
    });
    if (this.segmentFrames === expected) {
      await this.finishSegment();
      if (this.stopError) {
        throw this.stopError;
      }
    }
  }

  private startSegment(index: number): void {
    this.segmentIndex = index;
    this.segmentFrames = 0;
    this.segmentTarget = path.join(this.options.dir, segmentName(index, "jpeg"));
    this.encoder = new JpegSegmentEncoder({
      ffmpegPath: this.options.ffmpegPath,
      encoder: this.options.encoder!,
      width: this.options.width,
      height: this.options.height,
      fps: this.options.fps,
      bitrate: this.options.bitrate,
      segmentIndex: index,
      segmentSeconds: this.options.segmentSeconds,
      target: this.segmentTarget,
      log: this.options.log,
    });
  }

  private async finishSegment(): Promise<void> {
    const encoder = this.encoder;
    if (!encoder) {
      return;
    }
    await encoder.finish();
    this.encoder = null;
    const index = this.segmentIndex;
    const frameCount = this.segmentFrames;
    const probe = await probeSegment(
      this.options.ffprobePath,
      this.segmentTarget,
      frameCount,
      this.options.width,
      this.options.height,
    );
    const firstFrame = index * this.options.segmentFrames;
    const record: SegmentSidecar = {
      index,
      firstFrame,
      frameCount,
      bytes: probe.bytes,
      sha256: probe.sha256,
      codecConfigHash: null,
      firstPtsUs: Math.round((firstFrame * 1_000_000) / this.options.fps),
      file: path.basename(this.segmentTarget),
    };
    await writeSidecar(path.join(this.options.dir, sidecarName(index)), record);
    const stored = toRecord(record, this.options.dir);
    this.records.push(stored);
    this.options.onSegment(stored);
    this.options.log(
      `Segment ${index} closed: ${frameCount} frames, ${probe.bytes} bytes, ${probe.durationSec.toFixed(3)} s`,
    );
    // The segment is durable; a later abort must not delete it.
    this.segmentIndex = -1;
  }

  private async abortSegmentFiles(): Promise<void> {
    if (this.segmentIndex < 0) {
      return;
    }
    await unlink(this.segmentTarget).catch(() => undefined);
    await unlink(path.join(this.options.dir, sidecarName(this.segmentIndex))).catch(
      () => undefined,
    );
  }

  async finish(): Promise<void> {
    if (this.encoder) {
      await this.finishSegment();
    }
  }

  async abort(): Promise<void> {
    if (this.encoder) {
      await this.encoder.abort();
      this.encoder = null;
    }
    await this.abortSegmentFiles();
  }

  activeProcessPid(): number | null {
    return this.encoder?.childPid ?? null;
  }
}

class H264FrameSink implements FrameSink {
  readonly codec = "h264" as const;
  readonly records: SegmentRecord[];
  nextFrame: number;
  private stream: WriteStream | null = null;
  private segmentIndex = -1;
  private segmentFrames = 0;
  private segmentTarget = "";
  private segmentHash = createHash("sha256");
  private segmentBytes = 0;
  private codecConfigHash: string | null = null;
  private stopError: Error | null = null;

  constructor(
    private readonly options: SinkOptions,
    existing: SegmentRecord[],
    nextFrame: number,
  ) {
    this.records = [...existing];
    this.nextFrame = nextFrame;
    if (existing.length > 0) {
      this.codecConfigHash = existing[0]!.codecConfigHash;
    }
  }

  stopAtBoundary(error: Error): void {
    this.stopError ??= error;
  }

  async write(frameIndex: number, payload: Buffer): Promise<void> {
    if (frameIndex !== this.nextFrame) {
      throw new MediaError(
        "FRAME_ORDER",
        `Expected frame ${this.nextFrame} but received ${frameIndex}`,
      );
    }
    if (!isAnnexB(payload)) {
      throw new MediaError("FRAME_FORMAT", `Frame ${frameIndex} is not Annex-B H.264`);
    }
    const index = Math.floor(frameIndex / this.options.segmentFrames);
    if (!this.stream) {
      if (this.stopError) {
        throw this.stopError;
      }
      await this.options.beforeSegment?.();
      await this.startSegment(index, payload);
    }
    await new Promise<void>((resolve, reject) => {
      const stream = this.stream!;
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const onDrain = (): void => {
        cleanup();
        resolve();
      };
      const cleanup = (): void => {
        stream.off("error", onError);
        stream.off("drain", onDrain);
      };
      stream.once("error", onError);
      if (stream.write(payload)) {
        cleanup();
        resolve();
      } else {
        stream.once("drain", onDrain);
      }
    });
    this.segmentHash.update(payload);
    this.segmentBytes += payload.byteLength;
    this.segmentFrames += 1;
    this.nextFrame += 1;
    const expected = expectedSegmentFrames({
      segmentFrames: this.options.segmentFrames,
      expectedFrames: this.options.expectedFrames,
      index,
    });
    if (this.segmentFrames === expected) {
      await this.finishSegment();
      if (this.stopError) {
        throw this.stopError;
      }
    }
  }

  private async startSegment(index: number, firstPayload: Buffer): Promise<void> {
    if (index !== this.records.length) {
      throw new MediaError(
        "SEGMENT_ORDER",
        `Segment ${index} starts before ${this.records.length} completed segments`,
      );
    }
    if (!annexBHasIdr(firstPayload)) {
      throw new MediaError(
        "SEGMENT_NOT_KEYFRAME",
        `Segment ${index} does not start with an IDR access unit`,
      );
    }
    const configHash = annexBParameterSetHash(firstPayload);
    if (!configHash) {
      throw new MediaError(
        "CODEC_CONFIG_MISSING",
        `Segment ${index} has no in-band SPS/PPS before its IDR`,
      );
    }
    if (this.codecConfigHash && this.codecConfigHash !== configHash) {
      throw new MediaError(
        "CODEC_CONFIG_CHANGED",
        "SPS/PPS changed between segments; concatenation is unsafe",
      );
    }
    this.codecConfigHash = configHash;
    this.segmentIndex = index;
    this.segmentFrames = 0;
    this.segmentBytes = 0;
    this.segmentHash = createHash("sha256");
    this.segmentTarget = path.join(this.options.dir, segmentName(index, "h264"));
    this.stream = createWriteStream(this.segmentTarget, { flags: "w" });
    // Keep a permanent listener so a late stream error never becomes an
    // unhandled 'error' event; write() and finished() still surface it.
    this.stream.on("error", (error) => this.options.log(`Segment stream error: ${error.message}`));
  }

  private async finishSegment(): Promise<void> {
    const stream = this.stream;
    if (!stream) {
      return;
    }
    stream.end();
    await finished(stream);
    this.stream = null;
    const index = this.segmentIndex;
    const frameCount = this.segmentFrames;
    const sha256 = this.segmentHash.digest("hex");
    const firstFrame = index * this.options.segmentFrames;
    const record: SegmentSidecar = {
      index,
      firstFrame,
      frameCount,
      bytes: this.segmentBytes,
      sha256,
      codecConfigHash: this.codecConfigHash,
      firstPtsUs: Math.round((firstFrame * 1_000_000) / this.options.fps),
      file: path.basename(this.segmentTarget),
    };
    await writeSidecar(path.join(this.options.dir, sidecarName(index)), record);
    const stored = toRecord(record, this.options.dir);
    this.records.push(stored);
    this.options.onSegment(stored);
    this.options.log(
      `H.264 segment ${index} closed: ${frameCount} frames, ${this.segmentBytes} bytes`,
    );
    // The segment is durable; a later abort must not delete it.
    this.segmentIndex = -1;
  }

  async finish(): Promise<void> {
    if (this.stream) {
      await this.finishSegment();
    }
  }

  async abort(): Promise<void> {
    if (this.stream) {
      this.stream.destroy();
      this.stream = null;
    }
    await this.abortSegmentFiles();
  }

  /** Removes only an in-progress segment; completed segments stay for resume. */
  private async abortSegmentFiles(): Promise<void> {
    if (this.segmentIndex < 0) {
      return;
    }
    await unlink(this.segmentTarget).catch(() => undefined);
    await unlink(path.join(this.options.dir, sidecarName(this.segmentIndex))).catch(
      () => undefined,
    );
  }

  activeProcessPid(): number | null {
    return null;
  }
}

export function createSinkFromScan(
  options: SinkOptions,
  scan: ScanResult,
  preferredCodec: CaptureCodec | null,
): FrameSink | null {
  if (scan.nextFrame >= options.expectedFrames) {
    return null;
  }
  const codec = scan.codec ?? preferredCodec;
  if (!codec) {
    return null;
  }
  return codec === "jpeg"
    ? new JpegFrameSink(options, scan.records, scan.nextFrame)
    : new H264FrameSink(options, scan.records, scan.nextFrame);
}

export async function scanAndCreateSink(
  options: SinkOptions,
  preferredCodec: CaptureCodec | null,
): Promise<{
  sink: FrameSink | null;
  records: SegmentRecord[];
  nextFrame: number;
  codec: CaptureCodec | null;
}> {
  const scan = await scanSegments(options.dir, {
    expectedFrames: options.expectedFrames,
    segmentFrames: options.segmentFrames,
    log: options.log,
  });
  const sink = createSinkFromScan(options, scan, preferredCodec);
  return {
    sink,
    records: scan.records,
    nextFrame: scan.nextFrame,
    codec: scan.codec ?? preferredCodec,
  };
}

/** Streams a file and returns its SHA-256 without retaining it. */
export async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}
