import { toHex } from "@marble-studio/shared-types";
import { SIMULATION_DT } from "./constants.js";
import { SNAPSHOT_STRIDE } from "./snapshot.js";

/** Trace container from docs/01 §1.6: little-endian frames plus a SHA-256 footer. */
export const TRACE_FORMAT_VERSION = 1;
export const TRACE_MAGIC = 0x3154534d; // "MST1" in little-endian byte order
export const TRACE_HEADER_BYTES = 20;
export const TRACE_CHECKSUM_BYTES = 32;
export const MAX_TRACE_FRAMES = 10_000_000;

export interface TraceWriterOptions {
  marbleCount: number;
  dtSeconds?: number;
}

export interface TraceArtifact {
  bytes: Uint8Array;
  checksum: string;
  marbleCount: number;
  dtSeconds: number;
  frameCount: number;
  durationTicks: number;
  simulationMs: number;
}

export interface ParsedTrace {
  formatVersion: number;
  marbleCount: number;
  dtSeconds: number;
  frameCount: number;
  simulationMs: number;
  checksum: string;
  /** All frames concatenated: `frameCount * marbleCount * 7` floats. */
  frames: Float32Array;
}

function frameBytes(marbleCount: number): number {
  return marbleCount * SNAPSHOT_STRIDE * 4;
}

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto is unavailable; Node 22+ or a secure browser context is required");
  }
  return subtle;
}

async function digest(bytes: BufferSource): Promise<Uint8Array> {
  const buffer = await requireSubtle().digest("SHA-256", bytes);
  return new Uint8Array(buffer);
}

function validateMarbleCount(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new RangeError("marbleCount must be an integer between 1 and 1000");
  }
}

/**
 * Accumulates fixed-size frames and emits one versioned `.mst` buffer. The
 * writer does not touch the filesystem so the API, tests and a future worker
 * can all use it. `finish()` computes the SHA-256 footer over every byte before
 * it, including the patched header.
 */
export class TraceWriter {
  readonly marbleCount: number;
  readonly dtSeconds: number;
  private readonly chunks: Uint8Array[] = [];

  constructor(options: TraceWriterOptions) {
    validateMarbleCount(options.marbleCount);
    this.marbleCount = options.marbleCount;
    this.dtSeconds = options.dtSeconds ?? SIMULATION_DT;
    if (!Number.isFinite(this.dtSeconds) || this.dtSeconds <= 0) {
      throw new RangeError("dtSeconds must be a positive finite number");
    }
  }

  get frameCount(): number {
    return this.chunks.length;
  }

  /** Appends one snapshot; the buffer must cover every marble. */
  addFrame(transforms: Float32Array): void {
    const required = this.marbleCount * SNAPSHOT_STRIDE;
    if (transforms.length < required) {
      throw new RangeError("Snapshot buffer is too small for every marble");
    }
    const bytes = new Uint8Array(frameBytes(this.marbleCount));
    const view = new DataView(bytes.buffer);
    for (let index = 0; index < required; index += 1) {
      view.setFloat32(index * 4, transforms[index]!, true);
    }
    this.chunks.push(bytes);
    if (this.chunks.length > MAX_TRACE_FRAMES) {
      throw new RangeError(`A trace may contain at most ${MAX_TRACE_FRAMES} frames`);
    }
  }

  async finish(): Promise<TraceArtifact> {
    if (this.chunks.length === 0) {
      throw new Error("A trace needs at least one frame");
    }
    const frameCount = this.chunks.length;
    const bodyBytes = TRACE_HEADER_BYTES + frameCount * frameBytes(this.marbleCount);
    const bytes = new Uint8Array(bodyBytes + TRACE_CHECKSUM_BYTES);
    const view = new DataView(bytes.buffer);

    view.setUint32(0, TRACE_MAGIC, true);
    view.setUint16(4, TRACE_FORMAT_VERSION, true);
    view.setFloat32(6, this.dtSeconds, true);
    view.setUint16(10, this.marbleCount, true);
    view.setUint32(12, frameCount, true);
    const durationTicks = frameCount - 1;
    const simulationMs = Math.round(durationTicks * this.dtSeconds * 1000);
    view.setUint32(16, simulationMs, true);

    let offset = TRACE_HEADER_BYTES;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const checksumBytes = await digest(new Uint8Array(bytes.subarray(0, bodyBytes)));
    bytes.set(checksumBytes, bodyBytes);

    return {
      bytes,
      checksum: toHex(checksumBytes),
      marbleCount: this.marbleCount,
      dtSeconds: this.dtSeconds,
      frameCount,
      durationTicks,
      simulationMs,
    };
  }
}

function toUint8(input: ArrayBuffer | Uint8Array | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(input);
}

/** Parses and verifies a `.mst` buffer; never trusts the declared length alone. */
export async function readTrace(
  input: ArrayBuffer | Uint8Array | ArrayBufferView,
): Promise<ParsedTrace> {
  const bytes = toUint8(input);
  if (bytes.byteLength < TRACE_HEADER_BYTES + TRACE_CHECKSUM_BYTES) {
    throw new Error("Trace is shorter than the header and checksum footer");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== TRACE_MAGIC) {
    throw new Error("Trace magic does not match MST1");
  }
  const formatVersion = view.getUint16(4, true);
  if (formatVersion !== TRACE_FORMAT_VERSION) {
    throw new Error(
      `Unsupported trace format version ${formatVersion}; this build reads version ${TRACE_FORMAT_VERSION}`,
    );
  }
  const dtSeconds = view.getFloat32(6, true);
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    throw new Error("Trace declares an invalid timestep");
  }
  const marbleCount = view.getUint16(10, true);
  validateMarbleCount(marbleCount);
  const frameCount = view.getUint32(12, true);
  if (frameCount === 0 || frameCount > MAX_TRACE_FRAMES) {
    throw new Error(`Trace declares ${frameCount} frames`);
  }
  const simulationMs = view.getUint32(16, true);

  const expected = TRACE_HEADER_BYTES + frameCount * frameBytes(marbleCount) + TRACE_CHECKSUM_BYTES;
  if (expected !== bytes.byteLength) {
    throw new Error(
      `Trace length mismatch: header implies ${expected} bytes but the file has ${bytes.byteLength}`,
    );
  }

  const bodyBytes = expected - TRACE_CHECKSUM_BYTES;
  const computed = await digest(new Uint8Array(bytes.subarray(0, bodyBytes)));
  const stored = bytes.subarray(bodyBytes, expected);
  for (let index = 0; index < TRACE_CHECKSUM_BYTES; index += 1) {
    if (computed[index] !== stored[index]) {
      throw new Error("Trace checksum does not match its contents");
    }
  }

  const frames = new Float32Array(frameCount * marbleCount * SNAPSHOT_STRIDE);
  for (let index = 0; index < frames.length; index += 1) {
    frames[index] = view.getFloat32(TRACE_HEADER_BYTES + index * 4, true);
  }

  return {
    formatVersion,
    marbleCount,
    dtSeconds,
    frameCount,
    simulationMs,
    checksum: toHex(computed),
    frames,
  };
}
