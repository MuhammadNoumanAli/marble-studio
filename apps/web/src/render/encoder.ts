import {
  annexBNalTypes,
  frameDurationUs,
  frameTimestampUs,
  hasParameterSetsBeforeIdr,
  isAnnexB,
  type CaptureCodecName,
} from "./protocol.js";

export interface EncoderDiagnostics {
  kind: CaptureCodecName;
  codec: string | null;
  verification: string | null;
  fallbackReason: string | null;
  hardware: string | null;
}

export interface FrameEncoder {
  readonly kind: CaptureCodecName;
  readonly diagnostics: EncoderDiagnostics;
  encode(canvas: HTMLCanvasElement, frameIndex: number, keyFrame: boolean): Promise<Uint8Array>;
  finish(): Promise<void>;
  abort(): void;
}

export interface CreateEncoderOptions {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
}

const SELF_TEST_FRAMES = 30;
const SELF_TEST_TIMEOUT_MS = 30_000;
const FRAME_TIMEOUT_MS = 20_000;

interface Candidate {
  label: string;
  codec: string;
}

const CANDIDATES: readonly Candidate[] = [
  { label: "High", codec: "avc1.64002A" },
  { label: "Main", codec: "avc1.4D402A" },
  { label: "Baseline", codec: "avc1.42402A" },
];

function buildConfig(candidate: Candidate, options: CreateEncoderOptions): VideoEncoderConfig {
  return {
    codec: candidate.codec,
    width: options.width,
    height: options.height,
    bitrate: options.bitrate,
    framerate: options.fps,
    avc: { format: "annexb" },
    latencyMode: "quality",
    hardwareAcceleration: "prefer-hardware",
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  });
}

function paintProbeFrame(canvas: HTMLCanvasElement, index: number): void {
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("The probe canvas has no 2D context");
  }
  const hue = (index * 137) % 360;
  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, `hsl(${hue}, 70%, 45%)`);
  gradient.addColorStop(1, `hsl(${(hue + 80) % 360}, 60%, 22%)`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "rgba(255, 255, 255, 0.85)";
  context.font = `${Math.round(canvas.height / 6)}px sans-serif`;
  context.fillText(String(index), canvas.width * 0.1, canvas.height * 0.55);
}

interface SelfTestResult {
  codec: string;
  label: string;
  detail: string;
}

/**
 * Runs the 30-frame Annex-B self-test from docs/08 §8.7.2. A configuration is
 * only used for the real capture when every chunk arrives in Annex-B form with
 * exact index timestamps and SPS/PPS before the first IDR.
 */
async function runSelfTest(
  candidate: Candidate,
  options: CreateEncoderOptions,
): Promise<{ ok: true; value: SelfTestResult } | { ok: false; reason: string }> {
  const canvas = document.createElement("canvas");
  canvas.width = options.width;
  canvas.height = options.height;
  const config = buildConfig(candidate, options);
  let supported: VideoEncoderSupport;
  try {
    supported = await VideoEncoder.isConfigSupported(config);
  } catch (error) {
    return {
      ok: false,
      reason: `${candidate.codec}: isConfigSupported failed (${errorText(error)})`,
    };
  }
  if (!supported.supported) {
    return { ok: false, reason: `${candidate.codec}: configuration rejected` };
  }

  const chunks: Array<{
    timestamp: number;
    duration: number | null;
    type: string;
    bytes: Uint8Array;
  }> = [];
  const state: { error: string | null } = { error: null };
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      chunks.push({
        timestamp: chunk.timestamp,
        duration: chunk.duration,
        type: chunk.type,
        bytes,
      });
    },
    error: (error) => {
      state.error = errorText(error);
    },
  });

  try {
    await withTimeout(
      (async () => {
        encoder.configure(config);
        const expectedDuration = frameDurationUs(options.fps);
        for (let index = 0; index < SELF_TEST_FRAMES; index += 1) {
          paintProbeFrame(canvas, index);
          const frame = new VideoFrame(canvas, {
            timestamp: frameTimestampUs(index, options.fps),
            duration: expectedDuration,
          });
          try {
            encoder.encode(frame, { keyFrame: index === 0 });
          } finally {
            frame.close();
          }
        }
        await encoder.flush();
      })(),
      SELF_TEST_TIMEOUT_MS,
      `${candidate.codec}: self-test timed out`,
    );

    if (state.error) {
      return { ok: false, reason: `${candidate.codec}: encoder error (${state.error})` };
    }
    if (chunks.length !== SELF_TEST_FRAMES) {
      return {
        ok: false,
        reason: `${candidate.codec}: produced ${chunks.length} chunks for ${SELF_TEST_FRAMES} frames`,
      };
    }
    chunks.sort((left, right) => left.timestamp - right.timestamp);
    const expectedDuration = frameDurationUs(options.fps);
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!;
      if (chunk.timestamp !== frameTimestampUs(index, options.fps)) {
        return {
          ok: false,
          reason: `${candidate.codec}: chunk ${index} timestamp ${chunk.timestamp} is not index-derived`,
        };
      }
      if (chunk.duration !== expectedDuration) {
        return {
          ok: false,
          reason: `${candidate.codec}: chunk ${index} duration ${String(chunk.duration)} is not ${expectedDuration}`,
        };
      }
      if (!isAnnexB(chunk.bytes)) {
        return {
          ok: false,
          reason: `${candidate.codec}: chunk ${index} is not Annex-B (AVCC output)`,
        };
      }
    }
    const first = chunks[0]!;
    if (first.type !== "key") {
      return { ok: false, reason: `${candidate.codec}: first chunk is not a keyframe` };
    }
    const nalTypes = annexBNalTypes(first.bytes);
    if (!hasParameterSetsBeforeIdr(first.bytes)) {
      return {
        ok: false,
        reason: `${candidate.codec}: first keyframe lacks SPS/PPS before IDR (NAL ${nalTypes.join(",")})`,
      };
    }
    return {
      ok: true,
      value: {
        codec: candidate.codec,
        label: candidate.label,
        detail: `${candidate.label} ${candidate.codec} passed 30-frame Annex-B self-test`,
      },
    };
  } catch (error) {
    return { ok: false, reason: `${candidate.codec}: ${errorText(error)}` };
  } finally {
    try {
      if (encoder.state !== "closed") {
        encoder.close();
      }
    } catch {
      // Already closed by an encoder error.
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class H264FrameEncoder implements FrameEncoder {
  readonly kind = "h264" as const;
  private readonly pending = new Map<
    number,
    { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void; timer: number }
  >();
  private readonly encoder: VideoEncoder;
  private stopped = false;
  private fatal: Error | null = null;

  constructor(
    private readonly config: VideoEncoderConfig,
    private readonly options: CreateEncoderOptions,
    readonly diagnostics: EncoderDiagnostics,
  ) {
    this.encoder = new VideoEncoder({
      output: (chunk) => this.onChunk(chunk),
      error: (error) => this.failAll(new Error(`VideoEncoder failed: ${errorText(error)}`)),
    });
    this.encoder.configure(config);
  }

  private onChunk(chunk: EncodedVideoChunk): void {
    const index = Math.round((chunk.timestamp * this.options.fps) / 1_000_000);
    const pending = this.pending.get(index);
    if (!pending) {
      this.failAll(new Error(`The encoder emitted an unexpected frame ${index}`));
      return;
    }
    if (chunk.duration !== null && chunk.duration !== frameDurationUs(this.options.fps)) {
      this.failAll(
        new Error(
          `Frame ${index} has duration ${chunk.duration}; expected ${frameDurationUs(this.options.fps)}`,
        ),
      );
      return;
    }
    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);
    if (!this.pending.delete(index)) {
      return;
    }
    window.clearTimeout(pending.timer);
    pending.resolve(bytes);
  }

  encode(canvas: HTMLCanvasElement, frameIndex: number, keyFrame: boolean): Promise<Uint8Array> {
    if (this.fatal) {
      return Promise.reject(this.fatal);
    }
    if (this.stopped) {
      return Promise.reject(new Error("The encoder is closed"));
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(frameIndex);
        reject(new Error(`Frame ${frameIndex} was not encoded within ${FRAME_TIMEOUT_MS} ms`));
      }, FRAME_TIMEOUT_MS);
      this.pending.set(frameIndex, { resolve, reject, timer });
      const frame = new VideoFrame(canvas, {
        timestamp: frameTimestampUs(frameIndex, this.options.fps),
        duration: frameDurationUs(this.options.fps),
      });
      try {
        this.encoder.encode(frame, { keyFrame });
      } catch (error) {
        window.clearTimeout(timer);
        this.pending.delete(frameIndex);
        reject(new Error(errorText(error)));
      } finally {
        frame.close();
      }
    });
  }

  async finish(): Promise<void> {
    if (this.stopped) {
      return;
    }
    try {
      await this.encoder.flush();
    } finally {
      this.stopped = true;
      try {
        if (this.encoder.state !== "closed") {
          this.encoder.close();
        }
      } catch {
        // Closing an errored encoder can throw; the job already knows.
      }
    }
  }

  abort(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    try {
      if (this.encoder.state !== "closed") {
        this.encoder.close();
      }
    } catch {
      // Already errored.
    }
    this.failAll(new Error("The encoder was aborted"));
  }

  private failAll(error: Error): void {
    if (this.fatal) {
      return;
    }
    this.fatal = error;
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

class JpegFrameEncoder implements FrameEncoder {
  readonly kind = "jpeg" as const;

  constructor(readonly diagnostics: EncoderDiagnostics) {}

  encode(canvas: HTMLCanvasElement): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("The capture canvas could not produce a JPEG"));
            return;
          }
          blob
            .arrayBuffer()
            .then((buffer) => resolve(new Uint8Array(buffer)))
            .catch((error: unknown) => reject(new Error(errorText(error))));
        },
        "image/jpeg",
        0.92,
      );
    });
  }

  async finish(): Promise<void> {
    // Every JPEG is complete when toBlob resolves.
  }

  abort(): void {
    // Nothing to flush.
  }
}

/**
 * Chooses WebCodecs H.264 with Annex-B output when the self-test passes, and
 * otherwise falls back to JPEG. Both paths implement the same frame encoder
 * contract, so the capture loop is codec-agnostic.
 */
export async function createFrameEncoder(options: CreateEncoderOptions): Promise<FrameEncoder> {
  if (typeof VideoEncoder === "undefined") {
    return new JpegFrameEncoder({
      kind: "jpeg",
      codec: null,
      verification: null,
      fallbackReason: "WebCodecs VideoEncoder is unavailable in this browser",
      hardware: null,
    });
  }
  const failures: string[] = [];
  for (const candidate of CANDIDATES) {
    const result = await runSelfTest(candidate, options);
    if (result.ok) {
      return new H264FrameEncoder(buildConfig(candidate, options), options, {
        kind: "h264",
        codec: result.value.codec,
        verification: result.value.detail,
        fallbackReason: null,
        hardware: "prefer-hardware",
      });
    }
    failures.push(result.reason);
  }
  return new JpegFrameEncoder({
    kind: "jpeg",
    codec: null,
    verification: null,
    fallbackReason: failures.join("; ").slice(0, 900) || "No H.264 configuration was accepted",
    hardware: null,
  });
}
