/**
 * Frame-capture protocol constants and pure helpers shared by the offline
 * render page. Values mirror docs/08-performance.md §8.6. They are kept in one
 * place so the window check, timestamp derivation and trace geometry cannot
 * drift between the page and its tests.
 */

import type { RenderOverlayOptions } from "@marble-studio/shared-types";

/** Simulation ticks per second; the trace stores one tick per 1/60 s. */
export const TRACE_TICKS_PER_SECOND = 60;

export const WINDOW_FRAMES = 8;
export const WINDOW_BYTES = 32 * 1024 * 1024;
export const WS_BUFFERED_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const ACK_TIMEOUT_MS = 15_000;
export const PROGRESS_INTERVAL_MS = 2000;

export type CaptureCodecName = "h264" | "jpeg";

export interface CaptureParticipant {
  countryCode: string;
  displayName: string;
  seedIndex: number;
  colorPrimary: string;
}

export interface CaptureDescriptor {
  jobId: string;
  runId: string;
  raceName: string;
  projectName: string;
  width: number;
  height: number;
  fps: number;
  expectedFrames: number;
  bitrate: number;
  segmentFrames: number;
  segmentSeconds: number;
  apiOrigin: string;
  tracePath: string;
  eventsPath: string;
  traceUrl: string;
  eventsUrl: string;
  pageToken: string;
  traceChecksum: string;
  traceBytes: number;
  snapshotCount: number;
  snapshotIntervalTicks: number;
  startFrame: number;
  preferredCodec: CaptureCodecName | "auto";
  track: unknown;
  participants: CaptureParticipant[];
  camera: { aspect: string; config: unknown } | null;
  result: unknown;
  /** Phase 8 overlay switches; omitted jobs keep the Phase 7 overlay set. */
  overlays?: RenderOverlayOptions;
  /** Tick where the outro card starts, aligned with the audio outro bed. */
  outroStartTick?: number;
}

export interface ConfigureMessage extends CaptureDescriptor {
  type: "configure";
  protocolVersion: number;
  maxFrameBytes: number;
}

export interface TraceHeader {
  magic: number;
  formatVersion: number;
  flags: number;
  dtNumerator: number;
  dtDenominator: number;
  marbleCount: number;
  snapshotIntervalTicks: number;
  snapshotCount: number;
  simulationVersionCode: number;
  seed: bigint;
  metadataBytes: number;
  eventCount: number;
}

export const TRACE_MAGIC = 0x3154534d; // "MST1" little-endian
export const TRACE_HEADER_BYTES = 40;
export const TRACE_FOOTER_BYTES = 32;

/** Output frame `i` samples the simulation at `i * 60 / fps` ticks (§8.6.4). */
export function frameTick(frameIndex: number, fps: number): number {
  return (frameIndex * TRACE_TICKS_PER_SECOND) / fps;
}

export function frameTimestampUs(frameIndex: number, fps: number): number {
  return Math.round((frameIndex * 1_000_000) / fps);
}

export function frameDurationUs(fps: number): number {
  return Math.round(1_000_000 / fps);
}

/** Bytes of one snapshot record: 4-byte tick plus 7 floats per marble. */
export function snapshotRecordBytes(marbleCount: number, hasVelocity = false): number {
  return 4 + marbleCount * 7 * 4 + (hasVelocity ? marbleCount * 6 * 4 : 0);
}

export function parseTraceHeader(bytes: Uint8Array): TraceHeader {
  if (bytes.byteLength < TRACE_HEADER_BYTES) {
    throw new Error(`Trace header is ${bytes.byteLength} bytes; expected ${TRACE_HEADER_BYTES}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    magic: view.getUint32(0, true),
    formatVersion: view.getUint16(4, true),
    flags: view.getUint16(6, true),
    dtNumerator: view.getUint16(8, true),
    dtDenominator: view.getUint16(10, true),
    marbleCount: view.getUint16(12, true),
    snapshotIntervalTicks: view.getUint16(14, true),
    snapshotCount: view.getUint32(16, true),
    simulationVersionCode: view.getUint32(20, true),
    seed: view.getBigUint64(24, true),
    metadataBytes: view.getUint32(32, true),
    eventCount: view.getUint32(36, true),
  };
}

export interface AckTrackerOptions {
  startFrame: number;
}

/**
 * Tracks sent frames and the worker's cumulative acknowledgements. Any
 * regression or a byte total that disagrees with the page's own per-frame
 * sizes is a fatal protocol error (§8.6.3 rule 4).
 */
export class AckTracker {
  private readonly sizes: number[] = [];
  private totalSentBytes = 0;
  highestAcked: number;
  acceptedBytes = 0;
  outstandingBytes = 0;
  lastAckAt = Date.now();

  constructor(private readonly startFrame: number) {
    this.highestAcked = startFrame - 1;
  }

  get lastSent(): number {
    return this.startFrame - 1 + this.sizes.length;
  }

  get sentFrames(): number {
    return this.sizes.length;
  }

  get inFlight(): number {
    return this.sizes.length - (this.highestAcked - this.startFrame + 1);
  }

  recordSent(frameIndex: number, payloadBytes: number): void {
    if (frameIndex !== this.lastSent + 1) {
      throw new Error(`Frame ${frameIndex} was sent out of order`);
    }
    this.sizes.push(payloadBytes);
    this.totalSentBytes += payloadBytes;
    this.outstandingBytes += payloadBytes;
  }

  /** Returns an error string for a fatal protocol violation, else null. */
  applyAck(highestFrame: number, acceptedBytes: number): string | null {
    if (!Number.isInteger(highestFrame) || !Number.isInteger(acceptedBytes)) {
      return "The worker sent a non-integer acknowledgement";
    }
    if (highestFrame < this.highestAcked) {
      return `Acknowledgement regressed from frame ${this.highestAcked} to ${highestFrame}`;
    }
    if (highestFrame > this.lastSent) {
      return `The worker acknowledged frame ${highestFrame} before it was sent (last sent ${this.lastSent})`;
    }
    let cumulative = 0;
    for (let index = 0; index <= highestFrame - this.startFrame; index += 1) {
      cumulative += this.sizes[index] ?? 0;
    }
    if (acceptedBytes !== cumulative) {
      return `The worker accepted ${acceptedBytes} bytes through frame ${highestFrame}; the page sent ${cumulative}`;
    }
    if (acceptedBytes < this.acceptedBytes) {
      return `Acknowledged bytes regressed from ${this.acceptedBytes} to ${acceptedBytes}`;
    }
    this.acceptedBytes = acceptedBytes;
    this.highestAcked = highestFrame;
    this.outstandingBytes = this.totalSentBytes - cumulative;
    this.lastAckAt = Date.now();
    return null;
  }
}

export interface WindowInput {
  inFlight: number;
  outstandingBytes: number;
  payloadBytes: number;
  bufferedBytes: number;
  windowBytes?: number;
}

/** True when one more frame may be produced and sent (§8.6.3 rule 1). */
export function windowAllows(input: WindowInput): boolean {
  const windowBytes = input.windowBytes ?? WINDOW_BYTES;
  return (
    input.inFlight < WINDOW_FRAMES &&
    input.outstandingBytes + input.payloadBytes <= windowBytes &&
    input.bufferedBytes <= WS_BUFFERED_BYTES
  );
}

/** First Annex-B start code, if any. */
export function isAnnexB(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 3) {
    return false;
  }
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) {
    return true;
  }
  return (
    bytes.byteLength >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 1
  );
}

/** NAL unit types in order, scanning Annex-B start codes. */
export function annexBNalTypes(bytes: Uint8Array): number[] {
  const types: number[] = [];
  let index = 0;
  while (index + 3 < bytes.byteLength) {
    let start = -1;
    let codeBytes = 0;
    for (let cursor = index; cursor + 3 < bytes.byteLength; cursor += 1) {
      if (bytes[cursor] === 0 && bytes[cursor + 1] === 0) {
        if (bytes[cursor + 2] === 1) {
          start = cursor;
          codeBytes = 3;
          break;
        }
        if (bytes[cursor + 2] === 0 && cursor + 3 < bytes.byteLength && bytes[cursor + 3] === 1) {
          start = cursor;
          codeBytes = 4;
          break;
        }
      }
    }
    if (start < 0) {
      break;
    }
    const header = start + codeBytes;
    if (header >= bytes.byteLength) {
      break;
    }
    types.push(bytes[header]! & 0x1f);
    index = header + 1;
  }
  return types;
}

export function hasParameterSetsBeforeIdr(bytes: Uint8Array): boolean {
  const types = annexBNalTypes(bytes);
  const idr = types.indexOf(5);
  if (idr < 0) {
    return false;
  }
  return types.slice(0, idr).includes(7) && types.slice(0, idr).includes(8);
}
