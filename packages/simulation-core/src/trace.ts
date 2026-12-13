import { toHex } from "@marble-studio/shared-types";
import { SIMULATION_DT } from "./constants.js";
import { SNAPSHOT_STRIDE } from "./snapshot.js";

/**
 * Normative trace container from docs/08-performance.md §8.5. A `.mst` file is
 * a 40-byte little-endian header, UTF-8 JSON metadata, snapshot records and a
 * SHA-256 footer. Event records live in a JSON Lines sidecar; the combined
 * checksum covers the complete `.mst` file plus the complete sidecar.
 */
export const TRACE_FORMAT_VERSION = 1;
export const TRACE_MAGIC = 0x3154534d; // "MST1" in little-endian byte order
export const TRACE_HEADER_BYTES = 40;
export const TRACE_FOOTER_BYTES = 32;
export const TRACE_CHECKSUM_BYTES = TRACE_FOOTER_BYTES;
export const TRACE_COMBINED_PREFIX = "MST-TRACE\0";
export const TRACE_DT_NUMERATOR = 1;
export const TRACE_DT_DENOMINATOR = 60;
export const DEFAULT_SNAPSHOT_INTERVAL_TICKS = 1;
export const DEFAULT_SIMULATION_VERSION = "1.0.0";
export const DEFAULT_SIMULATION_VERSION_CODE = 10000;
export const DEFAULT_ENGINE_VERSION = "0.21.0";
/** Numeric simulation-version codes this build can read. */
export const SUPPORTED_SIMULATION_VERSION_CODES = [DEFAULT_SIMULATION_VERSION_CODE] as const;
export const MAX_TRACE_SNAPSHOTS = 10_000_000;
export const MAX_EVENT_LINE_BYTES = 4096;
const SNAPSHOT_TICK_BYTES = 4;
const POSITION_BYTES = SNAPSHOT_STRIDE * 4;
const VELOCITY_BYTES = 6 * 4;
const MAX_SAFE_TRACE_BYTES = 2_147_483_647;

export type TraceErrorCode =
  | "TRACE_TRUNCATED"
  | "TRACE_LENGTH_MISMATCH"
  | "TRACE_CORRUPT"
  | "TRACE_VERSION_UNSUPPORTED"
  | "TRACE_PARTICIPANT_MISMATCH"
  | "TRACE_STRUCTURE_INVALID"
  | "TRACE_DATA_INVALID";

export class TraceValidationError extends Error {
  readonly code: TraceErrorCode;

  constructor(code: TraceErrorCode, message: string) {
    super(message);
    this.name = "TraceValidationError";
    this.code = code;
  }
}

export interface TraceParticipant {
  slot: number;
  participantId: string;
  seedIndex: number;
  countryCode: string;
}

export interface TraceMetadata {
  formatVersion: number;
  simulationVersion: string;
  simulationVersionCode: number;
  raceId: string;
  runId: string;
  createdAt: string;
  seed: string;
  dt: string;
  snapshotIntervalTicks: number;
  positionUnits: "m";
  rotation: "quat_xyzw";
  engine: { rapier: string };
  participants: TraceParticipant[];
}

export interface TraceWriterOptions {
  marbleCount: number;
  seed: bigint;
  raceId: string;
  runId: string;
  createdAt: string;
  participants: readonly TraceParticipant[];
  simulationVersion?: string;
  simulationVersionCode?: number;
  snapshotIntervalTicks?: number;
  engineVersion?: string;
}

export interface TraceFinishOptions {
  eventsBytes?: Uint8Array;
  eventCount?: number;
}

export interface TraceArtifact {
  /** Complete `.mst` file bytes. */
  bytes: Uint8Array;
  eventsBytes: Uint8Array;
  /** Combined checksum stored on `SimulationRun.traceChecksum`. */
  checksum: string;
  /** SHA-256 footer covering the `.mst` bytes only. */
  footerChecksum: string;
  /** Sum of the `.mst` and event sidecar sizes. */
  traceBytes: number;
  marbleCount: number;
  snapshotCount: number;
  snapshotIntervalTicks: number;
  frameCount: number;
  durationTicks: number;
  durationSeconds: number;
  eventCount: number;
  metadataBytes: number;
}

export interface TraceEventHeader {
  formatVersion?: number;
  runId: string;
  simulationVersion: string;
}

export interface TraceEventRecord {
  tick: number;
  type: string;
  participantId?: string;
  seedIndex?: number;
  round?: number;
  data?: Record<string, unknown>;
}

export interface ParsedTraceEvents {
  header: { formatVersion: number; runId: string; simulationVersion: string };
  events: TraceEventRecord[];
}

export interface ReadTraceOptions {
  eventsBytes?: ArrayBuffer | Uint8Array | ArrayBufferView;
  expectedCombinedChecksum?: string;
  expectedParticipantCount?: number;
  expectedSeed?: bigint;
  expectedRunId?: string;
}

export interface ParsedTrace {
  formatVersion: number;
  simulationVersion: string;
  simulationVersionCode: number;
  raceId: string;
  runId: string;
  createdAt: string;
  seed: bigint;
  dtNumerator: number;
  dtDenominator: number;
  dtSeconds: number;
  marbleCount: number;
  snapshotIntervalTicks: number;
  snapshotCount: number;
  metadataBytes: number;
  eventCount: number;
  metadata: TraceMetadata;
  participants: TraceParticipant[];
  ticks: Uint32Array;
  /** Concatenated snapshots: `snapshotCount * marbleCount * 7` floats. */
  frames: Float32Array;
  /** Simulation ticks covered by the trace; equals `snapshotCount * interval`. */
  durationTicks: number;
  /**
   * Kept for callers that index the trace by simulation tick with interval 1.
   * Equals `durationTicks`, matching §8.5.1 compatibility semantics.
   */
  frameCount: number;
  durationSeconds: number;
  /** SHA-256 footer of the `.mst` bytes. */
  checksum: string;
  /** Combined checksum when the event sidecar was supplied. */
  combinedChecksum: string | null;
  traceBytes: number;
  events: ParsedTraceEvents | null;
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

function toUint8(input: ArrayBuffer | Uint8Array | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(input);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function validateMarbleCount(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new RangeError("marbleCount must be an integer between 1 and 1000");
  }
}

function validateInterval(interval: number): void {
  if (!Number.isInteger(interval) || interval < 1 || interval > 65_535) {
    throw new RangeError("snapshotIntervalTicks must be an integer between 1 and 65535");
  }
}

function validateParticipants(
  marbleCount: number,
  participants: readonly TraceParticipant[],
): TraceParticipant[] {
  if (participants.length !== marbleCount) {
    throw new RangeError(
      `The participant table has ${participants.length} rows but the trace declares ${marbleCount} marbles`,
    );
  }
  const seen = new Set<number>();
  const rows = participants.map((participant) => {
    if (!Number.isInteger(participant.slot) || participant.slot < 0) {
      throw new RangeError("Participant slots must be non-negative integers");
    }
    if (seen.has(participant.slot)) {
      throw new RangeError(`Duplicate participant slot ${participant.slot}`);
    }
    seen.add(participant.slot);
    if (typeof participant.participantId !== "string" || participant.participantId.length === 0) {
      throw new RangeError("Participant ids must be non-empty strings");
    }
    if (!Number.isInteger(participant.seedIndex) || participant.seedIndex < 0) {
      throw new RangeError("Participant seedIndex values must be non-negative integers");
    }
    return {
      slot: participant.slot,
      participantId: participant.participantId,
      seedIndex: participant.seedIndex,
      countryCode: participant.countryCode,
    };
  });
  rows.sort((left, right) => left.slot - right.slot);
  rows.forEach((row, index) => {
    if (row.slot !== index) {
      throw new RangeError("Participant slots must be unique and contiguous from 0");
    }
  });
  return rows;
}

function snapshotRecordBytes(marbleCount: number, hasVelocity: boolean): number {
  return (
    SNAPSHOT_TICK_BYTES +
    marbleCount * POSITION_BYTES +
    (hasVelocity ? marbleCount * VELOCITY_BYTES : 0)
  );
}

function buildMetadata(options: TraceWriterOptions, interval: number): TraceMetadata {
  return {
    formatVersion: TRACE_FORMAT_VERSION,
    simulationVersion: options.simulationVersion ?? DEFAULT_SIMULATION_VERSION,
    simulationVersionCode: options.simulationVersionCode ?? DEFAULT_SIMULATION_VERSION_CODE,
    raceId: options.raceId,
    runId: options.runId,
    createdAt: options.createdAt,
    seed: options.seed.toString(),
    dt: `${TRACE_DT_NUMERATOR}/${TRACE_DT_DENOMINATOR}`,
    snapshotIntervalTicks: interval,
    positionUnits: "m",
    rotation: "quat_xyzw",
    engine: { rapier: options.engineVersion ?? DEFAULT_ENGINE_VERSION },
    participants: options.participants.map((participant) => ({
      slot: participant.slot,
      participantId: participant.participantId,
      seedIndex: participant.seedIndex,
      countryCode: participant.countryCode,
    })),
  };
}

/**
 * Accumulates snapshot records and emits one normative `.mst` buffer plus the
 * combined checksum used by the API. The writer never touches the filesystem so
 * the API, tests and a future render worker share one implementation.
 */
export class TraceWriter {
  readonly marbleCount: number;
  readonly snapshotIntervalTicks: number;
  private readonly seed: bigint;
  private readonly metadata: TraceMetadata;
  private readonly metadataBytes: Uint8Array;
  private readonly chunks: Uint8Array[] = [];
  private readonly interval: number;

  constructor(options: TraceWriterOptions) {
    validateMarbleCount(options.marbleCount);
    if (options.seed < 0n || options.seed > 0xffffffffffffffffn) {
      throw new RangeError("seed must fit an unsigned 64-bit integer");
    }
    if (Number.isNaN(Date.parse(options.createdAt))) {
      throw new RangeError("createdAt must be an ISO-8601 timestamp");
    }
    if (typeof options.raceId !== "string" || options.raceId.length === 0) {
      throw new RangeError("raceId must be a non-empty string");
    }
    if (typeof options.runId !== "string" || options.runId.length === 0) {
      throw new RangeError("runId must be a non-empty string");
    }
    this.interval = options.snapshotIntervalTicks ?? DEFAULT_SNAPSHOT_INTERVAL_TICKS;
    validateInterval(this.interval);
    this.marbleCount = options.marbleCount;
    this.snapshotIntervalTicks = this.interval;
    this.seed = options.seed;
    this.metadata = buildMetadata(
      { ...options, participants: validateParticipants(options.marbleCount, options.participants) },
      this.interval,
    );
    this.metadataBytes = new TextEncoder().encode(JSON.stringify(this.metadata));
  }

  get snapshotCount(): number {
    return this.chunks.length;
  }

  get frameCount(): number {
    return this.snapshotCount * this.interval;
  }

  /** Appends one snapshot; ticks must advance by exactly the configured interval. */
  addSnapshot(tick: number, transforms: Float32Array): void {
    if (!Number.isInteger(tick) || tick < 0) {
      throw new RangeError("Snapshot ticks must be non-negative integers");
    }
    const expected = this.chunks.length * this.interval;
    if (tick !== expected) {
      throw new RangeError(`Expected snapshot tick ${expected} but received ${tick}`);
    }
    const required = this.marbleCount * SNAPSHOT_STRIDE;
    if (transforms.length < required) {
      throw new RangeError("Snapshot buffer is too small for every marble");
    }
    for (let index = 0; index < required; index += 1) {
      if (!Number.isFinite(transforms[index])) {
        throw new RangeError("Snapshot transforms must be finite");
      }
    }
    const bytes = new Uint8Array(snapshotRecordBytes(this.marbleCount, false));
    const view = new DataView(bytes.buffer);
    view.setUint32(0, tick, true);
    for (let index = 0; index < required; index += 1) {
      view.setFloat32(SNAPSHOT_TICK_BYTES + index * 4, transforms[index]!, true);
    }
    this.chunks.push(bytes);
    if (this.chunks.length > MAX_TRACE_SNAPSHOTS) {
      throw new RangeError(`A trace may contain at most ${MAX_TRACE_SNAPSHOTS} snapshots`);
    }
  }

  /** Backwards-compatible alias for callers that write one snapshot per tick. */
  addFrame(transforms: Float32Array): void {
    this.addSnapshot(this.chunks.length * this.interval, transforms);
  }

  async finish(options: TraceFinishOptions = {}): Promise<TraceArtifact> {
    if (this.chunks.length === 0) {
      throw new Error("A trace needs at least one snapshot");
    }
    const eventsBytes = options.eventsBytes ?? new Uint8Array(0);
    const derivedEventCount = countEventLines(eventsBytes);
    const eventCount = options.eventCount ?? derivedEventCount;
    if (
      options.eventsBytes &&
      options.eventCount !== undefined &&
      options.eventCount !== derivedEventCount
    ) {
      throw new RangeError(
        `eventCount ${options.eventCount} does not match ${derivedEventCount} event lines`,
      );
    }
    if (!options.eventsBytes && eventCount !== 0) {
      throw new RangeError("eventCount requires an event sidecar");
    }

    const bodyBytes =
      TRACE_HEADER_BYTES +
      this.metadataBytes.byteLength +
      this.chunks.length * snapshotRecordBytes(this.marbleCount, false);
    const totalBytes = bodyBytes + TRACE_FOOTER_BYTES;
    if (!Number.isSafeInteger(totalBytes)) {
      throw new RangeError("Trace is too large to address");
    }
    const bytes = new Uint8Array(totalBytes);
    const view = new DataView(bytes.buffer);

    view.setUint32(0, TRACE_MAGIC, true);
    view.setUint16(4, TRACE_FORMAT_VERSION, true);
    view.setUint16(6, 0, true);
    view.setUint16(8, TRACE_DT_NUMERATOR, true);
    view.setUint16(10, TRACE_DT_DENOMINATOR, true);
    view.setUint16(12, this.marbleCount, true);
    view.setUint16(14, this.interval, true);
    view.setUint32(16, this.chunks.length, true);
    view.setUint32(20, this.metadata.simulationVersionCode, true);
    view.setBigUint64(24, this.seed, true);
    view.setUint32(32, this.metadataBytes.byteLength, true);
    view.setUint32(36, eventCount, true);

    bytes.set(this.metadataBytes, TRACE_HEADER_BYTES);
    let offset = TRACE_HEADER_BYTES + this.metadataBytes.byteLength;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const footer = await digest(bytes.subarray(0, bodyBytes));
    bytes.set(footer, bodyBytes);

    const checksum = await combineTraceChecksum(bytes, eventsBytes);
    const snapshotCount = this.chunks.length;
    const durationTicks = snapshotCount * this.interval;

    return {
      bytes,
      eventsBytes,
      checksum,
      footerChecksum: toHex(footer),
      traceBytes: bytes.byteLength + eventsBytes.byteLength,
      marbleCount: this.marbleCount,
      snapshotCount,
      snapshotIntervalTicks: this.interval,
      frameCount: durationTicks,
      durationTicks,
      durationSeconds: durationTicks * SIMULATION_DT,
      eventCount,
      metadataBytes: this.metadataBytes.byteLength,
    };
  }
}

function countEventLines(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) {
    return 0;
  }
  const lines = decodeLines(bytes);
  // The first line is the sidecar header, not an event.
  return Math.max(0, lines.length - 1);
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Event sidecar is not valid UTF-8");
  }
}

function decodeLines(bytes: Uint8Array): string[] {
  return decodeUtf8(bytes)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function lineBytes(line: string): number {
  return new TextEncoder().encode(line).byteLength;
}

function orderedEvent(event: TraceEventRecord): Record<string, unknown> {
  if (!Number.isInteger(event.tick) || event.tick < 0) {
    throw new RangeError("Event ticks must be non-negative integers");
  }
  if (typeof event.type !== "string" || event.type.length === 0) {
    throw new RangeError("Event types must be non-empty strings");
  }
  const ordered: Record<string, unknown> = { tick: event.tick, type: event.type };
  if (event.participantId !== undefined) {
    ordered.participantId = event.participantId;
  }
  if (event.seedIndex !== undefined) {
    ordered.seedIndex = event.seedIndex;
  }
  if (event.round !== undefined) {
    ordered.round = event.round;
  }
  if (event.data !== undefined) {
    ordered.data = event.data;
  }
  return ordered;
}

/** Serializes the JSON Lines sidecar: one header line followed by ordered events. */
export function serializeTraceEvents(
  header: TraceEventHeader,
  events: readonly TraceEventRecord[],
): Uint8Array {
  if (typeof header.runId !== "string" || header.runId.length === 0) {
    throw new RangeError("Event header runId must be a non-empty string");
  }
  if (typeof header.simulationVersion !== "string" || header.simulationVersion.length === 0) {
    throw new RangeError("Event header simulationVersion must be a non-empty string");
  }
  const headerLine = JSON.stringify({
    formatVersion: header.formatVersion ?? TRACE_FORMAT_VERSION,
    runId: header.runId,
    simulationVersion: header.simulationVersion,
  });
  if (lineBytes(headerLine) > MAX_EVENT_LINE_BYTES) {
    throw new RangeError("Event header exceeds the 4 KiB line limit");
  }
  const lines = [headerLine];
  let previousTick = -1;
  for (const event of events) {
    if (event.tick < previousTick) {
      throw new RangeError("Events must be ordered by non-decreasing tick");
    }
    previousTick = event.tick;
    const line = JSON.stringify(orderedEvent(event));
    if (lineBytes(line) > MAX_EVENT_LINE_BYTES) {
      throw new RangeError("An event line exceeds the 4 KiB limit");
    }
    lines.push(line);
  }
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

export function parseEvents(
  input: ArrayBuffer | Uint8Array | ArrayBufferView,
  options: { expectedEventCount?: number; expectedRunId?: string } = {},
): ParsedTraceEvents {
  const lines = decodeLines(toUint8(input));
  if (lines.length === 0) {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Event sidecar is empty");
  }
  for (const line of lines) {
    if (lineBytes(line) > MAX_EVENT_LINE_BYTES) {
      throw new TraceValidationError(
        "TRACE_STRUCTURE_INVALID",
        "An event line exceeds the 4 KiB limit",
      );
    }
  }
  const headerRaw = parseJsonLine(lines[0]!, "event header");
  const headerFormat = headerRaw.formatVersion;
  if (headerFormat !== TRACE_FORMAT_VERSION) {
    throw new TraceValidationError(
      "TRACE_VERSION_UNSUPPORTED",
      `Unsupported event sidecar version ${String(headerFormat)}`,
    );
  }
  const headerRunId = headerRaw.runId;
  if (typeof headerRunId !== "string" || headerRunId.length === 0) {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Event header has no runId");
  }
  if (options.expectedRunId !== undefined && headerRunId !== options.expectedRunId) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Event sidecar belongs to run ${headerRunId}, not ${options.expectedRunId}`,
    );
  }
  const simulationVersion = headerRaw.simulationVersion;
  if (typeof simulationVersion !== "string" || simulationVersion.length === 0) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Event header has no simulationVersion",
    );
  }

  const events: TraceEventRecord[] = [];
  let previousTick = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const raw = parseJsonLine(lines[index]!, `event line ${index}`);
    const tick = raw.tick;
    if (typeof tick !== "number" || !Number.isInteger(tick) || tick < 0) {
      throw new TraceValidationError(
        "TRACE_STRUCTURE_INVALID",
        `Event line ${index} has an invalid tick`,
      );
    }
    if (tick < previousTick) {
      throw new TraceValidationError(
        "TRACE_STRUCTURE_INVALID",
        "Event ticks must be non-decreasing",
      );
    }
    previousTick = tick;
    const type = raw.type;
    if (typeof type !== "string" || type.length === 0) {
      throw new TraceValidationError("TRACE_STRUCTURE_INVALID", `Event line ${index} has no type`);
    }
    const event: TraceEventRecord = { tick, type };
    if (typeof raw.participantId === "string") {
      event.participantId = raw.participantId;
    }
    if (typeof raw.seedIndex === "number" && Number.isInteger(raw.seedIndex)) {
      event.seedIndex = raw.seedIndex;
    }
    if (typeof raw.round === "number" && Number.isInteger(raw.round)) {
      event.round = raw.round;
    }
    if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) {
      event.data = raw.data as Record<string, unknown>;
    }
    events.push(event);
  }

  if (options.expectedEventCount !== undefined && events.length !== options.expectedEventCount) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      `Event sidecar has ${events.length} events but the trace declares ${options.expectedEventCount}`,
    );
  }

  return {
    header: { formatVersion: TRACE_FORMAT_VERSION, runId: headerRunId, simulationVersion },
    events,
  };
}

function parseJsonLine(line: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", `${label} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", `${label} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/** `sha256("MST-TRACE\0" || mstBytes || eventsBytes)` from §8.5.6. */
export async function combineTraceChecksum(
  mstBytes: Uint8Array,
  eventsBytes: Uint8Array,
): Promise<string> {
  const prefix = new TextEncoder().encode(TRACE_COMBINED_PREFIX);
  const combined = new Uint8Array(prefix.byteLength + mstBytes.byteLength + eventsBytes.byteLength);
  combined.set(prefix, 0);
  combined.set(mstBytes, prefix.byteLength);
  combined.set(eventsBytes, prefix.byteLength + mstBytes.byteLength);
  return toHex(await digest(combined));
}

interface HeaderFields {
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

function readHeader(view: DataView, byteLength: number): HeaderFields {
  if (byteLength < TRACE_HEADER_BYTES + TRACE_FOOTER_BYTES) {
    throw new TraceValidationError(
      "TRACE_TRUNCATED",
      "Trace is shorter than the header and checksum footer",
    );
  }
  const magic = view.getUint32(0, true);
  if (magic !== TRACE_MAGIC) {
    throw new TraceValidationError("TRACE_VERSION_UNSUPPORTED", "Trace magic does not match MST1");
  }
  const formatVersion = view.getUint16(4, true);
  if (formatVersion !== TRACE_FORMAT_VERSION) {
    throw new TraceValidationError(
      "TRACE_VERSION_UNSUPPORTED",
      `Unsupported trace format version ${formatVersion}; this build reads version ${TRACE_FORMAT_VERSION}`,
    );
  }
  const flags = view.getUint16(6, true);
  if ((flags & 0xfffe) !== 0) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      `Trace sets reserved flag bits 0x${flags.toString(16)}`,
    );
  }
  const dtNumerator = view.getUint16(8, true);
  const dtDenominator = view.getUint16(10, true);
  if (dtNumerator !== TRACE_DT_NUMERATOR || dtDenominator !== TRACE_DT_DENOMINATOR) {
    throw new TraceValidationError(
      "TRACE_VERSION_UNSUPPORTED",
      `Trace timestep ${dtNumerator}/${dtDenominator} is not supported; expected 1/60`,
    );
  }
  return {
    formatVersion,
    flags,
    dtNumerator,
    dtDenominator,
    marbleCount: view.getUint16(12, true),
    snapshotIntervalTicks: view.getUint16(14, true),
    snapshotCount: view.getUint32(16, true),
    simulationVersionCode: view.getUint32(20, true),
    seed: view.getBigUint64(24, true),
    metadataBytes: view.getUint32(32, true),
    eventCount: view.getUint32(36, true),
  };
}

function parseMetadata(bytes: Uint8Array): TraceMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Trace metadata is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Trace metadata is not a JSON object",
    );
  }
  return parsed as TraceMetadata;
}

/** Parses and verifies a `.mst` buffer, optionally with its event sidecar. */
export async function readTrace(
  input: ArrayBuffer | Uint8Array | ArrayBufferView,
  options: ReadTraceOptions = {},
): Promise<ParsedTrace> {
  const bytes = toUint8(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = readHeader(view, bytes.byteLength);

  if (!Number.isInteger(header.marbleCount) || header.marbleCount < 1) {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Trace declares no marbles");
  }
  if (
    !Number.isInteger(header.snapshotIntervalTicks) ||
    header.snapshotIntervalTicks < 1 ||
    header.snapshotIntervalTicks > 65_535
  ) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Trace declares an invalid snapshot interval",
    );
  }
  if (header.snapshotCount < 1 || header.snapshotCount > MAX_TRACE_SNAPSHOTS) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      `Trace declares ${header.snapshotCount} snapshots`,
    );
  }
  if (!SUPPORTED_SIMULATION_VERSION_CODES.some((code) => code === header.simulationVersionCode)) {
    throw new TraceValidationError(
      "TRACE_VERSION_UNSUPPORTED",
      `Trace simulation version code ${header.simulationVersionCode} is not supported by this build`,
    );
  }
  if (header.metadataBytes > bytes.byteLength - TRACE_HEADER_BYTES - TRACE_FOOTER_BYTES) {
    throw new TraceValidationError("TRACE_TRUNCATED", "Trace metadata extends past the file");
  }

  const metadata = parseMetadata(
    bytes.subarray(TRACE_HEADER_BYTES, TRACE_HEADER_BYTES + header.metadataBytes),
  );
  if (metadata.formatVersion !== header.formatVersion) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata formatVersion does not match the header",
    );
  }
  if (metadata.simulationVersionCode !== header.simulationVersionCode) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata simulationVersionCode does not match the header",
    );
  }
  if (metadata.snapshotIntervalTicks !== header.snapshotIntervalTicks) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata snapshotIntervalTicks does not match the header",
    );
  }
  if (metadata.dt !== `${TRACE_DT_NUMERATOR}/${TRACE_DT_DENOMINATOR}`) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      `Metadata dt "${String(metadata.dt)}" does not describe 1/60`,
    );
  }
  if (metadata.seed !== header.seed.toString()) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata seed does not match the header seed",
    );
  }
  const participants = validateParticipantMetadata(metadata, header.marbleCount);
  if (
    options.expectedParticipantCount !== undefined &&
    participants.length !== options.expectedParticipantCount
  ) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace has ${participants.length} participants but ${options.expectedParticipantCount} were expected`,
    );
  }
  if (options.expectedRunId !== undefined && metadata.runId !== options.expectedRunId) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace belongs to run ${metadata.runId}, not ${options.expectedRunId}`,
    );
  }
  if (options.expectedSeed !== undefined && header.seed !== options.expectedSeed) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      "Trace seed does not match the expected seed",
    );
  }

  const hasVelocity = (header.flags & 0x0001) !== 0;
  const recordBytes = snapshotRecordBytes(header.marbleCount, hasVelocity);
  const bodyBytes = TRACE_HEADER_BYTES + header.metadataBytes + header.snapshotCount * recordBytes;
  const expectedBytes = bodyBytes + TRACE_FOOTER_BYTES;
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes > MAX_SAFE_TRACE_BYTES) {
    throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Trace length overflows");
  }
  if (bytes.byteLength < expectedBytes) {
    throw new TraceValidationError(
      "TRACE_TRUNCATED",
      `Trace is truncated: header implies ${expectedBytes} bytes but the file has ${bytes.byteLength}`,
    );
  }
  if (bytes.byteLength > expectedBytes) {
    throw new TraceValidationError(
      "TRACE_LENGTH_MISMATCH",
      `Trace has trailing bytes: header implies ${expectedBytes} but the file has ${bytes.byteLength}`,
    );
  }

  const footer = await digest(new Uint8Array(bytes.subarray(0, bodyBytes)));
  const storedFooter = bytes.subarray(bodyBytes, expectedBytes);
  if (!equalBytes(footer, storedFooter)) {
    throw new TraceValidationError("TRACE_CORRUPT", "Trace footer does not match its contents");
  }

  const frames = new Float32Array(header.snapshotCount * header.marbleCount * SNAPSHOT_STRIDE);
  const ticks = new Uint32Array(header.snapshotCount);
  const interval = header.snapshotIntervalTicks;
  let offset = TRACE_HEADER_BYTES + header.metadataBytes;
  for (let snapshot = 0; snapshot < header.snapshotCount; snapshot += 1) {
    const tick = view.getUint32(offset, true);
    if (tick !== snapshot * interval) {
      throw new TraceValidationError(
        "TRACE_STRUCTURE_INVALID",
        `Snapshot ${snapshot} has tick ${tick}; expected ${snapshot * interval}`,
      );
    }
    ticks[snapshot] = tick;
    offset += SNAPSHOT_TICK_BYTES;
    const base = snapshot * header.marbleCount * SNAPSHOT_STRIDE;
    for (let index = 0; index < header.marbleCount; index += 1) {
      const target = base + index * SNAPSHOT_STRIDE;
      for (let component = 0; component < SNAPSHOT_STRIDE; component += 1) {
        const value = view.getFloat32(offset + (index * SNAPSHOT_STRIDE + component) * 4, true);
        if (!Number.isFinite(value)) {
          throw new TraceValidationError(
            "TRACE_DATA_INVALID",
            `Snapshot ${snapshot} contains a non-finite transform`,
          );
        }
        frames[target + component] = value;
      }
      const qx = frames[target + 3]!;
      const qy = frames[target + 4]!;
      const qz = frames[target + 5]!;
      const qw = frames[target + 6]!;
      const norm = Math.hypot(qx, qy, qz, qw);
      if (Math.abs(norm - 1) > 1e-4) {
        throw new TraceValidationError(
          "TRACE_DATA_INVALID",
          `Snapshot ${snapshot} has a quaternion norm of ${norm.toFixed(6)}`,
        );
      }
    }
    offset +=
      header.marbleCount * POSITION_BYTES + (hasVelocity ? header.marbleCount * VELOCITY_BYTES : 0);
  }

  let events: ParsedTraceEvents | null = null;
  let combinedChecksum: string | null = null;
  if (options.eventsBytes) {
    const eventsBytes = toUint8(options.eventsBytes);
    events = parseEvents(eventsBytes, {
      expectedEventCount: header.eventCount,
      expectedRunId: metadata.runId,
    });
    combinedChecksum = await combineTraceChecksum(bytes, eventsBytes);
    if (
      options.expectedCombinedChecksum !== undefined &&
      combinedChecksum !== options.expectedCombinedChecksum
    ) {
      throw new TraceValidationError(
        "TRACE_CORRUPT",
        "Combined trace checksum does not match the stored run",
      );
    }
  } else if (header.eventCount !== 0 && options.expectedCombinedChecksum !== undefined) {
    throw new TraceValidationError(
      "TRACE_STRUCTURE_INVALID",
      "The event sidecar is required to verify the combined checksum",
    );
  }

  const durationTicks = header.snapshotCount * interval;

  return {
    formatVersion: header.formatVersion,
    simulationVersion: metadata.simulationVersion,
    simulationVersionCode: header.simulationVersionCode,
    raceId: metadata.raceId,
    runId: metadata.runId,
    createdAt: metadata.createdAt,
    seed: header.seed,
    dtNumerator: header.dtNumerator,
    dtDenominator: header.dtDenominator,
    dtSeconds: header.dtNumerator / header.dtDenominator,
    marbleCount: header.marbleCount,
    snapshotIntervalTicks: interval,
    snapshotCount: header.snapshotCount,
    metadataBytes: header.metadataBytes,
    eventCount: header.eventCount,
    metadata,
    participants,
    ticks,
    frames,
    durationTicks,
    frameCount: durationTicks,
    durationSeconds: durationTicks * (header.dtNumerator / header.dtDenominator),
    checksum: toHex(footer),
    combinedChecksum,
    traceBytes:
      bytes.byteLength + (options.eventsBytes ? toUint8(options.eventsBytes).byteLength : 0),
    events,
  };
}

function validateParticipantMetadata(
  metadata: TraceMetadata,
  marbleCount: number,
): TraceParticipant[] {
  if (!Array.isArray(metadata.participants)) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      "Trace metadata has no participant table",
    );
  }
  if (metadata.participants.length !== marbleCount) {
    throw new TraceValidationError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace declares ${marbleCount} marbles but lists ${metadata.participants.length} participants`,
    );
  }
  const seen = new Set<number>();
  const rows = metadata.participants.map((participant) => {
    if (!participant || typeof participant !== "object") {
      throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Participant row is not an object");
    }
    if (!Number.isInteger(participant.slot) || participant.slot < 0) {
      throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Participant slot is invalid");
    }
    if (seen.has(participant.slot)) {
      throw new TraceValidationError(
        "TRACE_PARTICIPANT_MISMATCH",
        `Duplicate participant slot ${participant.slot}`,
      );
    }
    seen.add(participant.slot);
    if (typeof participant.participantId !== "string" || participant.participantId.length === 0) {
      throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Participant id is missing");
    }
    if (!Number.isInteger(participant.seedIndex) || participant.seedIndex < 0) {
      throw new TraceValidationError("TRACE_STRUCTURE_INVALID", "Participant seedIndex is invalid");
    }
    return {
      slot: participant.slot,
      participantId: participant.participantId,
      seedIndex: participant.seedIndex,
      countryCode: String(participant.countryCode ?? ""),
    };
  });
  rows.sort((left, right) => left.slot - right.slot);
  rows.forEach((row, index) => {
    if (row.slot !== index) {
      throw new TraceValidationError(
        "TRACE_PARTICIPANT_MISMATCH",
        "Participant slots must be contiguous from 0",
      );
    }
  });
  return rows;
}

/**
 * Verifies a persisted bundle the way the render worker will: size first, then
 * the `.mst` footer, metadata, snapshots and event sidecar, then the combined
 * checksum stored on the run.
 */
export async function verifyTraceBundle(
  mstInput: ArrayBuffer | Uint8Array | ArrayBufferView,
  eventsInput: ArrayBuffer | Uint8Array | ArrayBufferView,
  options: {
    checksum: string;
    traceBytes?: number;
    participantCount?: number;
    seed?: bigint;
    runId?: string;
  },
): Promise<ParsedTrace> {
  const mstBytes = toUint8(mstInput);
  const eventsBytes = toUint8(eventsInput);
  const actualTraceBytes = mstBytes.byteLength + eventsBytes.byteLength;
  if (options.traceBytes !== undefined && options.traceBytes !== actualTraceBytes) {
    throw new TraceValidationError(
      "TRACE_LENGTH_MISMATCH",
      `Trace bundle is ${actualTraceBytes} bytes but the run recorded ${options.traceBytes}`,
    );
  }
  return readTrace(mstBytes, {
    eventsBytes,
    expectedCombinedChecksum: options.checksum,
    ...(options.participantCount !== undefined
      ? { expectedParticipantCount: options.participantCount }
      : {}),
    ...(options.seed !== undefined ? { expectedSeed: options.seed } : {}),
    ...(options.runId !== undefined ? { expectedRunId: options.runId } : {}),
  });
}

/** Simulation time of a tick at the fixed 60 Hz step. */
export function traceSeconds(tick: number): number {
  return tick / TRACE_DT_DENOMINATOR;
}
