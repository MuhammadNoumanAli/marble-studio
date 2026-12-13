import { describe, expect, it } from "vitest";
import { SNAPSHOT_STRIDE } from "./snapshot.js";
import {
  DEFAULT_SIMULATION_VERSION_CODE,
  TRACE_DT_DENOMINATOR,
  TRACE_DT_NUMERATOR,
  TRACE_FOOTER_BYTES,
  TRACE_FORMAT_VERSION,
  TRACE_HEADER_BYTES,
  TRACE_MAGIC,
  parseEvents,
  readTrace,
  serializeTraceEvents,
  verifyTraceBundle,
  TraceWriter,
  type TraceParticipant,
} from "./trace.js";

const SEED = 0x0123456789abcdefn;
const CREATED_AT = "2026-12-12T18:00:00.000Z";

function participants(count: number): TraceParticipant[] {
  return Array.from({ length: count }, (_, slot) => ({
    slot,
    participantId: `part-${slot}`,
    seedIndex: slot,
    countryCode: "AU",
  }));
}

function snapshot(marbleCount: number, tick: number): Float32Array {
  const transforms = new Float32Array(marbleCount * SNAPSHOT_STRIDE);
  for (let marble = 0; marble < marbleCount; marble += 1) {
    const offset = marble * SNAPSHOT_STRIDE;
    transforms[offset] = marble + tick * 0.5;
    transforms[offset + 1] = 3.5;
    transforms[offset + 2] = -marble;
    transforms[offset + 3] = 0;
    transforms[offset + 4] = 0;
    transforms[offset + 5] = 0;
    transforms[offset + 6] = 1;
  }
  return transforms;
}

function writer(
  marbleCount: number,
  overrides: Partial<ConstructorParameters<typeof TraceWriter>[0]> = {},
) {
  return new TraceWriter({
    marbleCount,
    seed: SEED,
    raceId: "race_test",
    runId: "run_test",
    createdAt: CREATED_AT,
    participants: participants(marbleCount),
    ...overrides,
  });
}

async function rehash(bytes: Uint8Array): Promise<Uint8Array> {
  const out = new Uint8Array(bytes);
  const body = out.subarray(0, out.byteLength - TRACE_FOOTER_BYTES);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  out.set(digest, out.byteLength - TRACE_FOOTER_BYTES);
  return out;
}

async function buildTrace(marbleCount = 3, snapshots = 5) {
  const model = writer(marbleCount);
  for (let tick = 0; tick < snapshots; tick += 1) {
    model.addSnapshot(tick, snapshot(marbleCount, tick));
  }
  return model.finish();
}

describe("normative MST1 trace", () => {
  it("writes the §8.5 header, metadata and snapshot records", async () => {
    const artifact = await buildTrace(3, 5);
    expect(artifact.snapshotCount).toBe(5);
    expect(artifact.durationTicks).toBe(5);
    expect(artifact.frameCount).toBe(5);
    expect(artifact.eventCount).toBe(0);
    expect(artifact.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.footerChecksum).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.checksum).not.toBe(artifact.footerChecksum);
    expect(artifact.traceBytes).toBe(artifact.bytes.byteLength);

    const view = new DataView(artifact.bytes.buffer);
    expect(view.getUint32(0, true)).toBe(TRACE_MAGIC);
    expect(new TextDecoder().decode(artifact.bytes.subarray(0, 4))).toBe("MST1");
    expect(view.getUint16(4, true)).toBe(TRACE_FORMAT_VERSION);
    expect(view.getUint16(6, true)).toBe(0);
    expect(view.getUint16(8, true)).toBe(TRACE_DT_NUMERATOR);
    expect(view.getUint16(10, true)).toBe(TRACE_DT_DENOMINATOR);
    expect(view.getUint16(12, true)).toBe(3);
    expect(view.getUint16(14, true)).toBe(1);
    expect(view.getUint32(16, true)).toBe(5);
    expect(view.getUint32(20, true)).toBe(DEFAULT_SIMULATION_VERSION_CODE);
    expect(view.getBigUint64(24, true)).toBe(SEED);
    expect(view.getUint32(32, true)).toBe(artifact.metadataBytes);
    expect(view.getUint32(36, true)).toBe(0);
    expect(artifact.bytes.byteLength).toBe(
      TRACE_HEADER_BYTES + artifact.metadataBytes + 5 * (4 + 3 * 28) + TRACE_FOOTER_BYTES,
    );

    const parsed = await readTrace(artifact.bytes);
    expect(parsed.checksum).toBe(artifact.footerChecksum);
    expect(parsed.combinedChecksum).toBeNull();
    expect(parsed.marbleCount).toBe(3);
    expect(parsed.snapshotCount).toBe(5);
    expect(parsed.durationTicks).toBe(5);
    expect(parsed.durationSeconds).toBeCloseTo(5 / 60, 6);
    expect(parsed.seed).toBe(SEED);
    expect(parsed.metadata).toMatchObject({
      formatVersion: 1,
      simulationVersion: "1.0.0",
      simulationVersionCode: DEFAULT_SIMULATION_VERSION_CODE,
      raceId: "race_test",
      runId: "run_test",
      createdAt: CREATED_AT,
      seed: "81985529216486895",
      dt: "1/60",
      snapshotIntervalTicks: 1,
      positionUnits: "m",
      rotation: "quat_xyzw",
      engine: { rapier: "0.21.0" },
    });
    expect(parsed.participants.map((row) => row.participantId)).toEqual([
      "part-0",
      "part-1",
      "part-2",
    ]);
    expect(Array.from(parsed.ticks)).toEqual([0, 1, 2, 3, 4]);
    expect(parsed.frames).toHaveLength(5 * 3 * SNAPSHOT_STRIDE);
    const last = (4 * 3 + 2) * SNAPSHOT_STRIDE;
    expect(parsed.frames[last]).toBeCloseTo(4, 6);
  });

  it("produces byte-identical artifacts for identical inputs", async () => {
    const [first, second] = await Promise.all([buildTrace(2, 3), buildTrace(2, 3)]);
    expect(second.bytes).toEqual(first.bytes);
    expect(second.checksum).toBe(first.checksum);
    expect(second.footerChecksum).toBe(first.footerChecksum);
  });

  it("stores the event sidecar and verifies the combined checksum", async () => {
    const eventsBytes = serializeTraceEvents({ runId: "run_test", simulationVersion: "1.0.0" }, [
      { tick: 0, type: "race.countdown", data: { seconds: 3 } },
      { tick: 180, type: "race.start" },
      { tick: 181, type: "finish", participantId: "part-0", seedIndex: 0 },
    ]);
    const model = writer(3);
    for (let tick = 0; tick < 3; tick += 1) {
      model.addSnapshot(tick, snapshot(3, tick));
    }
    const artifact = await model.finish({ eventsBytes });
    expect(artifact.eventCount).toBe(3);
    expect(artifact.traceBytes).toBe(artifact.bytes.byteLength + eventsBytes.byteLength);
    expect(artifact.checksum).not.toBe(artifact.footerChecksum);
    expect(new DataView(artifact.bytes.buffer).getUint32(36, true)).toBe(3);

    const parsed = await readTrace(artifact.bytes, {
      eventsBytes,
      expectedCombinedChecksum: artifact.checksum,
    });
    expect(parsed.combinedChecksum).toBe(artifact.checksum);
    expect(parsed.events?.events).toHaveLength(3);
    expect(parsed.events?.header).toEqual({
      formatVersion: 1,
      runId: "run_test",
      simulationVersion: "1.0.0",
    });
    expect(parsed.events?.events[1]).toMatchObject({ tick: 180, type: "race.start" });

    const verified = await verifyTraceBundle(artifact.bytes, eventsBytes, {
      checksum: artifact.checksum,
      traceBytes: artifact.traceBytes,
      participantCount: 3,
      seed: SEED,
      runId: "run_test",
    });
    expect(verified.snapshotCount).toBe(3);
  });

  it("supports snapshot intervals above one tick", async () => {
    const model = writer(2, { snapshotIntervalTicks: 2 });
    model.addSnapshot(0, snapshot(2, 0));
    model.addSnapshot(2, snapshot(2, 2));
    const artifact = await model.finish();
    expect(artifact.snapshotCount).toBe(2);
    expect(artifact.durationTicks).toBe(4);
    expect(artifact.frameCount).toBe(4);
    const parsed = await readTrace(artifact.bytes);
    expect(Array.from(parsed.ticks)).toEqual([0, 2]);
    expect(parsed.durationTicks).toBe(4);
  });
});

describe("trace validation", () => {
  it("rejects truncation, trailing bytes and footer corruption with codes", async () => {
    const artifact = await buildTrace(2, 2);

    await expect(
      readTrace(artifact.bytes.subarray(0, artifact.bytes.byteLength - 1)),
    ).rejects.toMatchObject({ code: "TRACE_TRUNCATED" });
    await expect(readTrace(artifact.bytes.subarray(0, 20))).rejects.toMatchObject({
      code: "TRACE_TRUNCATED",
    });
    const trailing = new Uint8Array(artifact.bytes.byteLength + 1);
    trailing.set(artifact.bytes);
    await expect(readTrace(trailing)).rejects.toMatchObject({ code: "TRACE_LENGTH_MISMATCH" });

    const corrupted = new Uint8Array(artifact.bytes);
    corrupted[TRACE_HEADER_BYTES + artifact.metadataBytes + 8] =
      (corrupted[TRACE_HEADER_BYTES + artifact.metadataBytes + 8] ?? 0) ^ 0xff;
    await expect(readTrace(corrupted)).rejects.toMatchObject({ code: "TRACE_CORRUPT" });
  });

  it("rejects unsupported magic, format versions and simulation version codes", async () => {
    const artifact = await buildTrace(1, 1);
    const badMagic = new Uint8Array(artifact.bytes);
    new DataView(badMagic.buffer).setUint32(0, 0x12345678, true);
    await expect(readTrace(badMagic)).rejects.toMatchObject({ code: "TRACE_VERSION_UNSUPPORTED" });

    const badVersion = new Uint8Array(artifact.bytes);
    new DataView(badVersion.buffer).setUint16(4, 99, true);
    await expect(readTrace(badVersion)).rejects.toMatchObject({
      code: "TRACE_VERSION_UNSUPPORTED",
    });

    const badCode = new Uint8Array(artifact.bytes);
    new DataView(badCode.buffer).setUint32(20, 20000, true);
    await expect(readTrace(badCode)).rejects.toMatchObject({ code: "TRACE_VERSION_UNSUPPORTED" });

    const badTimestep = new Uint8Array(artifact.bytes);
    new DataView(badTimestep.buffer).setUint16(10, 30, true);
    await expect(readTrace(badTimestep)).rejects.toMatchObject({
      code: "TRACE_VERSION_UNSUPPORTED",
    });

    const reservedFlag = new Uint8Array(artifact.bytes);
    new DataView(reservedFlag.buffer).setUint16(6, 0x0002, true);
    await expect(readTrace(reservedFlag)).rejects.toMatchObject({
      code: "TRACE_STRUCTURE_INVALID",
    });
  });

  it("rejects participant mismatches and bad snapshot data", async () => {
    const artifact = await buildTrace(2, 2);
    await expect(readTrace(artifact.bytes, { expectedParticipantCount: 3 })).rejects.toMatchObject({
      code: "TRACE_PARTICIPANT_MISMATCH",
    });
    await expect(readTrace(artifact.bytes, { expectedSeed: 1n })).rejects.toMatchObject({
      code: "TRACE_PARTICIPANT_MISMATCH",
    });
    await expect(readTrace(artifact.bytes, { expectedRunId: "other" })).rejects.toMatchObject({
      code: "TRACE_PARTICIPANT_MISMATCH",
    });

    const model = writer(1);
    model.addSnapshot(0, new Float32Array([0, 0, 0, 0, 0, 0, 0]));
    const badQuaternion = await model.finish();
    await expect(readTrace(badQuaternion.bytes)).rejects.toMatchObject({
      code: "TRACE_DATA_INVALID",
    });
  });

  it("rejects non-monotonic snapshot ticks even with a valid footer", async () => {
    const model = writer(1);
    model.addSnapshot(0, snapshot(1, 0));
    model.addSnapshot(1, snapshot(1, 1));
    const artifact = await model.finish();
    const tampered = new Uint8Array(artifact.bytes);
    const second = TRACE_HEADER_BYTES + artifact.metadataBytes + (4 + 28);
    new DataView(tampered.buffer).setUint32(second, 7, true);
    const rehashed = await rehash(tampered);
    await expect(readTrace(rehashed)).rejects.toMatchObject({ code: "TRACE_STRUCTURE_INVALID" });
  });

  it("rejects event sidecars with bad ordering, counts or checksums", async () => {
    expect(() =>
      serializeTraceEvents({ runId: "run_test", simulationVersion: "1.0.0" }, [
        { tick: 5, type: "finish" },
        { tick: 2, type: "winner" },
      ]),
    ).toThrow(/non-decreasing/);

    expect(() =>
      parseEvents(
        new TextEncoder().encode(
          [
            '{"formatVersion":1,"runId":"run_test","simulationVersion":"1.0.0"}',
            '{"tick":5,"type":"finish"}',
            '{"tick":2,"type":"winner"}',
          ].join("\n"),
        ),
      ),
    ).toThrow(/non-decreasing/);

    const eventsBytes = serializeTraceEvents({ runId: "run_test", simulationVersion: "1.0.0" }, [
      { tick: 0, type: "race.countdown" },
      { tick: 1, type: "race.start" },
    ]);
    const model = writer(1);
    model.addSnapshot(0, snapshot(1, 0));
    const artifact = await model.finish({ eventsBytes });
    await expect(
      readTrace(artifact.bytes, { eventsBytes, expectedCombinedChecksum: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "TRACE_CORRUPT" });

    const missingEvent = new TextEncoder().encode(
      '{"formatVersion":1,"runId":"run_test","simulationVersion":"1.0.0"}\n{"tick":0,"type":"race.countdown"}\n',
    );
    await expect(readTrace(artifact.bytes, { eventsBytes: missingEvent })).rejects.toMatchObject({
      code: "TRACE_STRUCTURE_INVALID",
    });

    const wrongHeader = new TextEncoder().encode(
      '{"formatVersion":1,"runId":"other_run","simulationVersion":"1.0.0"}\n',
    );
    expect(() => parseEvents(wrongHeader, { expectedRunId: "run_test" })).toThrow(/belongs to run/);
  });

  it("validates writer input before emitting bytes", async () => {
    await expect(writer(2).finish()).rejects.toThrow(/at least one snapshot/);
    const model = writer(2);
    expect(() => model.addSnapshot(1, snapshot(2, 0))).toThrow(/Expected snapshot tick 0/);
    expect(() => model.addSnapshot(0, new Float32Array(SNAPSHOT_STRIDE))).toThrow(/too small/);
    expect(
      () =>
        new TraceWriter({
          marbleCount: 2,
          seed: SEED,
          raceId: "race_test",
          runId: "run_test",
          createdAt: CREATED_AT,
          participants: participants(1),
        }),
    ).toThrow(/participant table/);
    expect(
      () =>
        new TraceWriter({
          marbleCount: 2,
          seed: -1n,
          raceId: "race_test",
          runId: "run_test",
          createdAt: CREATED_AT,
          participants: participants(2),
        }),
    ).toThrow(/unsigned 64-bit/);
  });
});
