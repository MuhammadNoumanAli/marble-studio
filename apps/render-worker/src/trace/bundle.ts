import { createHash, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import {
  MAX_EVENT_LINE_BYTES,
  SUPPORTED_SIMULATION_VERSION_CODES,
  TRACE_COMBINED_PREFIX,
  TRACE_FOOTER_BYTES,
  TRACE_FORMAT_VERSION,
  TRACE_HEADER_BYTES,
  TRACE_MAGIC,
  parseEvents,
} from "@marble-studio/simulation-core";
import type { VerifiedTrace } from "../types.js";

const MAX_EVENTS_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_STRIDE = 7;
const TICK_BYTES = 4;
const FLOAT_BYTES = 4;

export class TraceFileError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TraceFileError";
  }
}

interface TraceHeader {
  formatVersion: number;
  flags: number;
  marbleCount: number;
  snapshotIntervalTicks: number;
  snapshotCount: number;
  simulationVersionCode: number;
  seed: bigint;
  metadataBytes: number;
  eventCount: number;
}

interface TraceMetadataFile {
  formatVersion: number;
  simulationVersion: string;
  simulationVersionCode: number;
  runId: string;
  seed: string;
  dt: string;
  snapshotIntervalTicks: number;
  participants: Array<{
    slot: number;
    participantId: string;
    seedIndex: number;
    countryCode: string;
  }>;
}

function readHeader(bytes: Buffer): TraceHeader {
  if (bytes.byteLength < TRACE_HEADER_BYTES) {
    throw new TraceFileError("TRACE_TRUNCATED", "Trace is shorter than its 40-byte header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== TRACE_MAGIC) {
    throw new TraceFileError("TRACE_VERSION_UNSUPPORTED", "Trace magic does not match MST1");
  }
  const formatVersion = view.getUint16(4, true);
  if (formatVersion !== TRACE_FORMAT_VERSION) {
    throw new TraceFileError(
      "TRACE_VERSION_UNSUPPORTED",
      `Trace format version ${formatVersion} is not supported; this worker reads ${TRACE_FORMAT_VERSION}`,
    );
  }
  const flags = view.getUint16(6, true);
  if ((flags & 0xfffe) !== 0) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      `Trace sets reserved flag bits 0x${flags.toString(16)}`,
    );
  }
  const dtNumerator = view.getUint16(8, true);
  const dtDenominator = view.getUint16(10, true);
  if (dtNumerator !== 1 || dtDenominator !== 60) {
    throw new TraceFileError(
      "TRACE_VERSION_UNSUPPORTED",
      `Trace timestep ${dtNumerator}/${dtDenominator} is not the supported 1/60`,
    );
  }
  const header: TraceHeader = {
    formatVersion,
    flags,
    marbleCount: view.getUint16(12, true),
    snapshotIntervalTicks: view.getUint16(14, true),
    snapshotCount: view.getUint32(16, true),
    simulationVersionCode: view.getUint32(20, true),
    seed: view.getBigUint64(24, true),
    metadataBytes: view.getUint32(32, true),
    eventCount: view.getUint32(36, true),
  };
  if (header.marbleCount < 1 || header.marbleCount > 1000) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace declares an invalid marble count");
  }
  if (header.snapshotIntervalTicks < 1) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace declares an invalid interval");
  }
  if (header.snapshotCount < 1) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace declares no snapshots");
  }
  if (
    !(SUPPORTED_SIMULATION_VERSION_CODES as readonly number[]).includes(
      header.simulationVersionCode,
    )
  ) {
    throw new TraceFileError(
      "TRACE_VERSION_UNSUPPORTED",
      `Trace simulation version code ${header.simulationVersionCode} is not supported by this worker`,
    );
  }
  return header;
}

function parseMetadata(
  bytes: Buffer,
  header: TraceHeader,
  expectedRunId: string,
  expectedParticipantCount: number,
): { metadata: TraceMetadataFile; participants: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace metadata is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace metadata is not a JSON object");
  }
  const metadata = parsed as TraceMetadataFile;
  if (metadata.formatVersion !== header.formatVersion) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata formatVersion does not match the header",
    );
  }
  if (metadata.simulationVersionCode !== header.simulationVersionCode) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata simulationVersionCode does not match the header",
    );
  }
  if (metadata.snapshotIntervalTicks !== header.snapshotIntervalTicks) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      "Metadata snapshotIntervalTicks does not match the header",
    );
  }
  if (metadata.dt !== "1/60") {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      `Metadata dt "${String(metadata.dt)}" does not describe 1/60`,
    );
  }
  if (typeof metadata.runId !== "string" || metadata.runId.length === 0) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Trace metadata has no runId");
  }
  if (metadata.runId !== expectedRunId) {
    throw new TraceFileError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace belongs to run ${metadata.runId}, not ${expectedRunId}`,
    );
  }
  if (metadata.seed !== header.seed.toString()) {
    throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Metadata seed does not match the header");
  }
  if (!Array.isArray(metadata.participants)) {
    throw new TraceFileError(
      "TRACE_PARTICIPANT_MISMATCH",
      "Trace metadata has no participant table",
    );
  }
  if (metadata.participants.length !== header.marbleCount) {
    throw new TraceFileError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace declares ${header.marbleCount} marbles but lists ${metadata.participants.length} participants`,
    );
  }
  if (expectedParticipantCount > 0 && metadata.participants.length !== expectedParticipantCount) {
    throw new TraceFileError(
      "TRACE_PARTICIPANT_MISMATCH",
      `Trace has ${metadata.participants.length} participants but the claim lists ${expectedParticipantCount}`,
    );
  }
  const seen = new Set<number>();
  for (const participant of metadata.participants) {
    if (!participant || typeof participant !== "object") {
      throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Participant row is not an object");
    }
    if (!Number.isInteger(participant.slot) || participant.slot < 0) {
      throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Participant slot is invalid");
    }
    if (seen.has(participant.slot)) {
      throw new TraceFileError(
        "TRACE_PARTICIPANT_MISMATCH",
        `Duplicate participant slot ${participant.slot}`,
      );
    }
    seen.add(participant.slot);
    if (typeof participant.participantId !== "string" || participant.participantId.length === 0) {
      throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Participant id is missing");
    }
    if (!Number.isInteger(participant.seedIndex) || participant.seedIndex < 0) {
      throw new TraceFileError("TRACE_STRUCTURE_INVALID", "Participant seedIndex is invalid");
    }
  }
  for (let slot = 0; slot < header.marbleCount; slot += 1) {
    if (!seen.has(slot)) {
      throw new TraceFileError(
        "TRACE_PARTICIPANT_MISMATCH",
        "Participant slots must be contiguous from 0",
      );
    }
  }
  return { metadata, participants: metadata.participants.length };
}

/**
 * Validates one snapshot record in place. `offset` points at the tick field.
 * No snapshot data is retained, so worker memory stays constant for long runs.
 */
function validateRecord(
  buffer: Buffer,
  offset: number,
  snapshotIndex: number,
  interval: number,
  marbleCount: number,
  hasVelocity: boolean,
): void {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const tick = view.getUint32(offset, true);
  const expectedTick = snapshotIndex * interval;
  if (tick !== expectedTick) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      `Snapshot ${snapshotIndex} has tick ${tick}; expected ${expectedTick}`,
    );
  }
  const transforms = offset + TICK_BYTES;
  for (let index = 0; index < marbleCount; index += 1) {
    const base = transforms + index * SNAPSHOT_STRIDE * FLOAT_BYTES;
    for (let component = 0; component < SNAPSHOT_STRIDE; component += 1) {
      const value = view.getFloat32(base + component * FLOAT_BYTES, true);
      if (!Number.isFinite(value)) {
        throw new TraceFileError(
          "TRACE_DATA_INVALID",
          `Snapshot ${snapshotIndex} contains a non-finite transform`,
        );
      }
    }
    const qx = view.getFloat32(base + 3 * FLOAT_BYTES, true);
    const qy = view.getFloat32(base + 4 * FLOAT_BYTES, true);
    const qz = view.getFloat32(base + 5 * FLOAT_BYTES, true);
    const qw = view.getFloat32(base + 6 * FLOAT_BYTES, true);
    const norm = Math.hypot(qx, qy, qz, qw);
    if (Math.abs(norm - 1) > 1e-4) {
      throw new TraceFileError(
        "TRACE_DATA_INVALID",
        `Snapshot ${snapshotIndex} has a quaternion norm of ${norm.toFixed(6)}`,
      );
    }
  }
  if (hasVelocity) {
    const velocityBase = transforms + marbleCount * SNAPSHOT_STRIDE * FLOAT_BYTES;
    for (let index = 0; index < marbleCount * 6; index += 1) {
      const value = view.getFloat32(velocityBase + index * FLOAT_BYTES, true);
      if (!Number.isFinite(value)) {
        throw new TraceFileError(
          "TRACE_DATA_INVALID",
          `Snapshot ${snapshotIndex} contains a non-finite velocity`,
        );
      }
    }
  }
}

async function readRange(path: string, start: number, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await handle.read(buffer, offset, length - offset, start + offset);
      if (bytesRead === 0) {
        throw new TraceFileError("TRACE_TRUNCATED", "Trace ended while reading its header");
      }
      offset += bytesRead;
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

function digestOf(hash: Hash): string {
  return hash.digest("hex");
}

/**
 * Streaming equivalent of `verifyTraceBundle` from simulation-core. It never
 * materializes snapshots, so a 10-minute 100-marble trace is verified in
 * constant memory. Order follows docs/08 §8.5.8: header, metadata, length,
 * snapshots, footer, events and the combined checksum.
 */
export async function verifyTraceFiles(options: {
  mstPath: string;
  eventsPath: string;
  expectedChecksum: string;
  expectedTraceBytes: number;
  expectedRunId: string;
  expectedParticipantCount: number;
}): Promise<VerifiedTrace> {
  const mstInfo = await stat(options.mstPath).catch(() => null);
  if (!mstInfo?.isFile()) {
    throw new TraceFileError("TRACE_TRUNCATED", "The trace file is missing from storage");
  }
  const eventsInfo = await stat(options.eventsPath).catch(() => null);
  if (!eventsInfo?.isFile()) {
    throw new TraceFileError("TRACE_TRUNCATED", "The event sidecar is missing from storage");
  }
  if (eventsInfo.size > MAX_EVENTS_BYTES) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      `The event sidecar is ${eventsInfo.size} bytes; the worker limit is ${MAX_EVENTS_BYTES}`,
    );
  }
  if (mstInfo.size < TRACE_HEADER_BYTES + TRACE_FOOTER_BYTES) {
    throw new TraceFileError("TRACE_TRUNCATED", "Trace is shorter than its header and footer");
  }

  const headerBytes = await readRange(options.mstPath, 0, TRACE_HEADER_BYTES);
  const header = readHeader(headerBytes);
  if (header.metadataBytes > mstInfo.size - TRACE_HEADER_BYTES - TRACE_FOOTER_BYTES) {
    throw new TraceFileError("TRACE_TRUNCATED", "Trace metadata extends past the file");
  }
  const metadataBytes = await readRange(options.mstPath, TRACE_HEADER_BYTES, header.metadataBytes);
  const { metadata } = parseMetadata(
    metadataBytes,
    header,
    options.expectedRunId,
    options.expectedParticipantCount,
  );

  const hasVelocity = (header.flags & 0x0001) !== 0;
  const recordBytes =
    TICK_BYTES +
    header.marbleCount * (SNAPSHOT_STRIDE * FLOAT_BYTES + (hasVelocity ? 6 * FLOAT_BYTES : 0));
  const bodyBytes = TRACE_HEADER_BYTES + header.metadataBytes + header.snapshotCount * recordBytes;
  const expectedMstBytes = bodyBytes + TRACE_FOOTER_BYTES;
  if (mstInfo.size < expectedMstBytes) {
    throw new TraceFileError(
      "TRACE_TRUNCATED",
      `Trace is truncated: header implies ${expectedMstBytes} bytes but the file has ${mstInfo.size}`,
    );
  }
  if (mstInfo.size > expectedMstBytes) {
    throw new TraceFileError(
      "TRACE_LENGTH_MISMATCH",
      `Trace has trailing bytes: header implies ${expectedMstBytes} but the file has ${mstInfo.size}`,
    );
  }
  const totalBytes = mstInfo.size + eventsInfo.size;
  if (totalBytes !== options.expectedTraceBytes) {
    throw new TraceFileError(
      "TRACE_LENGTH_MISMATCH",
      `Trace bundle is ${totalBytes} bytes but the run recorded ${options.expectedTraceBytes}`,
    );
  }

  const footerHash = createHash("sha256");
  const combinedHash = createHash("sha256");
  combinedHash.update(Buffer.from(TRACE_COMBINED_PREFIX, "utf8"));

  let position = 0;
  let pendingStart = 0;
  let snapshotIndex = 0;
  let pending = Buffer.alloc(0);
  let footerBytes: Buffer = Buffer.alloc(0);
  const dataStart = TRACE_HEADER_BYTES + header.metadataBytes;

  for await (const chunk of createReadStream(options.mstPath)) {
    const chunkStart = position;
    const chunkEnd = position + chunk.byteLength;
    const bodyPart =
      chunkStart < bodyBytes
        ? chunk.subarray(0, Math.min(chunk.byteLength, bodyBytes - chunkStart))
        : Buffer.alloc(0);
    const footerPart =
      chunkEnd > bodyBytes ? chunk.subarray(Math.max(0, bodyBytes - chunkStart)) : Buffer.alloc(0);
    if (bodyPart.byteLength > 0) {
      footerHash.update(bodyPart);
    }
    if (footerPart.byteLength > 0) {
      footerBytes = Buffer.concat([footerBytes, footerPart]);
    }
    combinedHash.update(chunk);
    position = chunkEnd;

    if (bodyPart.byteLength > 0) {
      pending = pending.byteLength === 0 ? bodyPart : Buffer.concat([pending, bodyPart]);
      if (pendingStart < dataStart) {
        const drop = Math.min(pending.byteLength, dataStart - pendingStart);
        pending = pending.subarray(drop);
        pendingStart += drop;
      }
      while (pending.byteLength >= recordBytes) {
        validateRecord(
          pending,
          0,
          snapshotIndex,
          header.snapshotIntervalTicks,
          header.marbleCount,
          hasVelocity,
        );
        snapshotIndex += 1;
        pending = pending.subarray(recordBytes);
        pendingStart += recordBytes;
      }
    }
  }

  if (snapshotIndex !== header.snapshotCount) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      `Trace contains ${snapshotIndex} snapshot records but declares ${header.snapshotCount}`,
    );
  }
  if (footerBytes.byteLength !== TRACE_FOOTER_BYTES) {
    throw new TraceFileError("TRACE_TRUNCATED", "Trace footer is incomplete");
  }
  const computedFooter = digestOf(footerHash);
  const storedFooter = footerBytes.toString("hex");
  if (computedFooter !== storedFooter) {
    throw new TraceFileError("TRACE_CORRUPT", "Trace footer does not match its contents");
  }

  const eventChunks: Buffer[] = [];
  for await (const chunk of createReadStream(options.eventsPath)) {
    combinedHash.update(chunk);
    eventChunks.push(Buffer.from(chunk));
  }
  const eventsBuffer = Buffer.concat(eventChunks);
  try {
    parseEvents(eventsBuffer, {
      expectedEventCount: header.eventCount,
      expectedRunId: metadata.runId,
    });
  } catch (error) {
    throw new TraceFileError(
      "TRACE_STRUCTURE_INVALID",
      error instanceof Error ? error.message : "The event sidecar is invalid",
    );
  }
  // Belt and braces: the shared parser already enforces this, but the worker
  // never lets an oversized line reach the render page.
  for (const line of eventsBuffer.toString("utf8").split("\n")) {
    if (Buffer.byteLength(line, "utf8") > MAX_EVENT_LINE_BYTES) {
      throw new TraceFileError("TRACE_STRUCTURE_INVALID", "An event line exceeds 4 KiB");
    }
  }

  const combinedChecksum = digestOf(combinedHash);
  if (combinedChecksum !== options.expectedChecksum) {
    throw new TraceFileError(
      "TRACE_CORRUPT",
      "Combined trace checksum does not match the stored run",
    );
  }

  return {
    mstBytes: mstInfo.size,
    eventsBytes: eventsInfo.size,
    totalBytes,
    marbleCount: header.marbleCount,
    snapshotCount: header.snapshotCount,
    snapshotIntervalTicks: header.snapshotIntervalTicks,
    durationTicks: header.snapshotCount * header.snapshotIntervalTicks,
    simulationVersion: metadata.simulationVersion,
    simulationVersionCode: header.simulationVersionCode,
    runId: metadata.runId,
    seed: header.seed.toString(),
    eventCount: header.eventCount,
    hasVelocity,
    combinedChecksum,
    footerChecksum: computedFooter,
  };
}
