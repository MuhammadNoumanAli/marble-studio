import { interpolateTransforms } from "@marble-studio/simulation-core";
import {
  TRACE_FOOTER_BYTES,
  TRACE_HEADER_BYTES,
  TRACE_MAGIC,
  parseTraceHeader,
  snapshotRecordBytes,
  type TraceHeader,
} from "./protocol.js";

export class TraceWindowError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TraceWindowError";
  }
}

export interface TraceWindowParticipant {
  slot: number;
  participantId: string;
  seedIndex: number;
  countryCode: string;
}

export interface OpenTraceWindowOptions {
  /** Trace endpoint without the token query parameter. */
  traceUrl: string;
  token: string;
  expectedRunId: string;
  expectedSnapshotCount: number;
  expectedSnapshotIntervalTicks: number;
  expectedParticipantCount: number;
}

const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const TARGET_WINDOW_BYTES = 8 * 1024 * 1024;
const MIN_WINDOW_SNAPSHOTS = 120;
const MAX_WINDOW_SNAPSHOTS = 900;

interface TraceWindowMetadata {
  runId?: unknown;
  participants?: unknown;
}

function parseContentRange(value: string | null): { start: number; end: number; total: number } {
  const match = value ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value) : null;
  if (!match) {
    throw new TraceWindowError(
      "TRACE_RANGE_UNSUPPORTED",
      `The trace endpoint returned an unusable Content-Range "${value ?? ""}"`,
    );
  }
  return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
}

/**
 * Reads a normative `.mst` trace over HTTP Range requests, keeping only a
 * rolling window of decoded snapshots. A long trace is never downloaded whole,
 * which is what keeps page memory bounded during a 60-second capture.
 */
export class TraceWindowReader {
  readonly interval: number;
  readonly marbleCount: number;
  readonly snapshotCount: number;
  readonly participants: TraceWindowParticipant[];
  readonly recordBytes: number;
  readonly totalBytes: number;

  private readonly endpoint: string;
  private readonly dataStart: number;
  private readonly windowSnapshots: number;
  private cacheFrom = 0;
  private cacheTo = -1;
  private cache: Float32Array[] = [];

  private constructor(
    endpoint: string,
    header: TraceHeader,
    dataStart: number,
    totalBytes: number,
    participants: TraceWindowParticipant[],
  ) {
    this.endpoint = endpoint;
    this.interval = header.snapshotIntervalTicks;
    this.marbleCount = header.marbleCount;
    this.snapshotCount = header.snapshotCount;
    this.participants = participants;
    this.dataStart = dataStart;
    this.totalBytes = totalBytes;
    this.recordBytes = snapshotRecordBytes(header.marbleCount, false);
    this.windowSnapshots = Math.min(
      MAX_WINDOW_SNAPSHOTS,
      Math.max(
        MIN_WINDOW_SNAPSHOTS,
        Math.floor(TARGET_WINDOW_BYTES / Math.max(1, this.recordBytes)),
      ),
    );
  }

  static async open(options: OpenTraceWindowOptions): Promise<TraceWindowReader> {
    const url = new URL(options.traceUrl);
    url.searchParams.set("token", options.token);

    const fetchRange = async (
      start: number,
      end: number,
    ): Promise<{ bytes: Uint8Array; total: number }> => {
      const response = await fetch(url, {
        headers: { range: `bytes=${start}-${end}` },
        cache: "no-store",
      });
      if (response.status !== 206) {
        await response.body?.cancel().catch(() => undefined);
        throw new TraceWindowError(
          "TRACE_RANGE_UNSUPPORTED",
          `The trace endpoint returned ${response.status} for bytes=${start}-${end}; HTTP Range is required`,
        );
      }
      const range = parseContentRange(response.headers.get("content-range"));
      if (range.start !== start || range.end !== end) {
        throw new TraceWindowError(
          "TRACE_RANGE_MISMATCH",
          `The trace returned bytes ${range.start}-${range.end} for a request of ${start}-${end}`,
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength !== end - start + 1) {
        throw new TraceWindowError(
          "TRACE_LENGTH_MISMATCH",
          `The trace returned ${bytes.byteLength} bytes for a ${end - start + 1}-byte range`,
        );
      }
      return { bytes, total: range.total };
    };

    const headerRead = await fetchRange(0, TRACE_HEADER_BYTES - 1);
    const header = parseTraceHeader(headerRead.bytes);
    if (header.magic !== TRACE_MAGIC) {
      throw new TraceWindowError("TRACE_CORRUPT", "The trace magic is not MST1");
    }
    if (header.formatVersion !== 1) {
      throw new TraceWindowError(
        "TRACE_VERSION_UNSUPPORTED",
        `The trace format version ${header.formatVersion} is not supported`,
      );
    }
    if (header.dtNumerator !== 1 || header.dtDenominator !== 60) {
      throw new TraceWindowError(
        "TRACE_STRUCTURE_INVALID",
        `The trace timestep is ${header.dtNumerator}/${header.dtDenominator}; the render page expects 1/60`,
      );
    }
    if (header.snapshotCount !== options.expectedSnapshotCount) {
      throw new TraceWindowError(
        "TRACE_LENGTH_MISMATCH",
        `The trace declares ${header.snapshotCount} snapshots; the job expects ${options.expectedSnapshotCount}`,
      );
    }
    if (header.snapshotIntervalTicks !== options.expectedSnapshotIntervalTicks) {
      throw new TraceWindowError(
        "TRACE_LENGTH_MISMATCH",
        `The trace interval is ${header.snapshotIntervalTicks}; the job expects ${options.expectedSnapshotIntervalTicks}`,
      );
    }
    if (header.marbleCount !== options.expectedParticipantCount) {
      throw new TraceWindowError(
        "TRACE_PARTICIPANT_MISMATCH",
        `The trace has ${header.marbleCount} marbles; the race has ${options.expectedParticipantCount} participants`,
      );
    }
    if (header.metadataBytes < 2 || header.metadataBytes > MAX_METADATA_BYTES) {
      throw new TraceWindowError(
        "TRACE_STRUCTURE_INVALID",
        `The trace metadata length ${header.metadataBytes} is out of bounds`,
      );
    }
    const dataStart = TRACE_HEADER_BYTES + header.metadataBytes;
    const expectedTotal =
      dataStart +
      header.snapshotCount * snapshotRecordBytes(header.marbleCount, false) +
      TRACE_FOOTER_BYTES;
    if (expectedTotal !== headerRead.total) {
      throw new TraceWindowError(
        "TRACE_LENGTH_MISMATCH",
        `The trace is ${headerRead.total} bytes but its header implies ${expectedTotal}`,
      );
    }

    const metadataRead = await fetchRange(TRACE_HEADER_BYTES, dataStart - 1);
    let metadata: TraceWindowMetadata;
    try {
      metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(metadataRead.bytes));
    } catch {
      throw new TraceWindowError("TRACE_STRUCTURE_INVALID", "The trace metadata is not valid JSON");
    }
    if (typeof metadata.runId !== "string" || metadata.runId !== options.expectedRunId) {
      throw new TraceWindowError(
        "TRACE_PARTICIPANT_MISMATCH",
        `The trace belongs to run ${String(metadata.runId)}, not ${options.expectedRunId}`,
      );
    }
    const rawParticipants = metadata.participants;
    if (!Array.isArray(rawParticipants) || rawParticipants.length !== header.marbleCount) {
      throw new TraceWindowError(
        "TRACE_PARTICIPANT_MISMATCH",
        "The trace metadata does not describe every marble",
      );
    }
    const participants = rawParticipants.map((entry, index) => {
      const row = entry as Record<string, unknown>;
      if (
        row.slot !== index ||
        typeof row.participantId !== "string" ||
        !Number.isInteger(row.seedIndex) ||
        typeof row.countryCode !== "string"
      ) {
        throw new TraceWindowError(
          "TRACE_PARTICIPANT_MISMATCH",
          `Trace participant row ${index} is invalid or out of slot order`,
        );
      }
      return {
        slot: index,
        participantId: row.participantId,
        seedIndex: row.seedIndex as number,
        countryCode: row.countryCode,
      };
    });

    return new TraceWindowReader(url.toString(), header, dataStart, headerRead.total, participants);
  }

  private covers(index: number): boolean {
    return this.cache.length > 0 && index >= this.cacheFrom && index <= this.cacheTo;
  }

  private async load(index: number): Promise<void> {
    const last = this.snapshotCount - 1;
    const target = Math.min(Math.max(0, index), last);
    let from = Math.max(0, target - Math.floor(this.windowSnapshots / 4));
    const to = Math.min(last, from + this.windowSnapshots - 1);
    if (to === last && to - from + 1 < this.windowSnapshots) {
      from = Math.max(0, to - this.windowSnapshots + 1);
    }
    const start = this.dataStart + from * this.recordBytes;
    const end = this.dataStart + (to + 1) * this.recordBytes - 1;
    const response = await fetch(this.endpoint, {
      headers: { range: `bytes=${start}-${end}` },
      cache: "no-store",
    });
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => undefined);
      throw new TraceWindowError(
        "TRACE_RANGE_UNSUPPORTED",
        `The snapshot window returned ${response.status}; HTTP Range is required`,
      );
    }
    const range = parseContentRange(response.headers.get("content-range"));
    if (range.start !== start || range.end !== end) {
      throw new TraceWindowError(
        "TRACE_RANGE_MISMATCH",
        `The snapshot window returned bytes ${range.start}-${range.end} for ${start}-${end}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== end - start + 1) {
      throw new TraceWindowError(
        "TRACE_LENGTH_MISMATCH",
        `The snapshot window returned ${bytes.byteLength} bytes; expected ${end - start + 1}`,
      );
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const floats = this.marbleCount * 7;
    const frames: Float32Array[] = [];
    for (let cursor = from; cursor <= to; cursor += 1) {
      const offset = (cursor - from) * this.recordBytes;
      const tick = view.getUint32(offset, true);
      const expectedTick = cursor * this.interval;
      if (tick !== expectedTick) {
        throw new TraceWindowError(
          "TRACE_STRUCTURE_INVALID",
          `Snapshot ${cursor} records tick ${tick}; expected ${expectedTick}`,
        );
      }
      const transforms = new Float32Array(floats);
      for (let index = 0; index < floats; index += 1) {
        const value = view.getFloat32(offset + 4 + index * 4, true);
        if (!Number.isFinite(value)) {
          throw new TraceWindowError(
            "TRACE_DATA_INVALID",
            `Snapshot ${cursor} contains a non-finite transform`,
          );
        }
        transforms[index] = value;
      }
      frames.push(transforms);
    }
    this.cache = frames;
    this.cacheFrom = from;
    this.cacheTo = to;
  }

  private async snapshot(index: number): Promise<Float32Array> {
    if (!this.covers(index)) {
      await this.load(index);
    }
    const frame = this.cache[index - this.cacheFrom];
    if (!frame) {
      throw new TraceWindowError("TRACE_STRUCTURE_INVALID", `Snapshot ${index} is unavailable`);
    }
    return frame;
  }

  /** Writes interpolated transforms for a simulation tick into `out`. */
  async transformsAtTick(tick: number, out: Float32Array): Promise<void> {
    const duration = this.snapshotCount * this.interval;
    const clamped = Math.min(Math.max(0, tick), duration);
    const position = clamped / this.interval;
    const a = Math.min(this.snapshotCount - 1, Math.floor(position));
    const b = Math.min(this.snapshotCount - 1, a + 1);
    const alpha = a === b ? 0 : Math.min(1, Math.max(0, position - a));
    const previous = await this.snapshot(a);
    const current = b === a ? previous : await this.snapshot(b);
    interpolateTransforms(previous, current, alpha, out);
  }
}
