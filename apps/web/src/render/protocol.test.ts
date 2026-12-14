import { describe, expect, it } from "vitest";
import {
  WINDOW_BYTES,
  WINDOW_FRAMES,
  WS_BUFFERED_BYTES,
  AckTracker,
  annexBNalTypes,
  frameDurationUs,
  frameTick,
  frameTimestampUs,
  hasParameterSetsBeforeIdr,
  isAnnexB,
  parseTraceHeader,
  snapshotRecordBytes,
  windowAllows,
} from "./protocol.js";

function annexB(...nals: Array<{ type: number; fourByte?: boolean }>): Uint8Array {
  const bytes: number[] = [];
  for (const nal of nals) {
    if (nal.fourByte) {
      bytes.push(0, 0, 0, 1);
    } else {
      bytes.push(0, 0, 1);
    }
    bytes.push(nal.type, 0xaa, 0xbb);
  }
  return Uint8Array.from(bytes);
}

function headerBytes(
  overrides: Partial<Record<"marbleCount" | "snapshotCount", number>> = {},
): Uint8Array {
  const bytes = new Uint8Array(40);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x3154534d, true);
  view.setUint16(4, 1, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, 1, true);
  view.setUint16(10, 60, true);
  view.setUint16(12, overrides.marbleCount ?? 7, true);
  view.setUint16(14, 2, true);
  view.setUint32(16, overrides.snapshotCount ?? 900, true);
  view.setUint32(20, 6, true);
  view.setBigUint64(24, 0x0123456789abcdefn, true);
  view.setUint32(32, 512, true);
  view.setUint32(36, 4, true);
  return bytes;
}

describe("frame timeline helpers", () => {
  it("samples ticks and timestamps from the frame index", () => {
    expect(frameTick(0, 30)).toBe(0);
    expect(frameTick(30, 30)).toBe(60);
    expect(frameTick(45, 60)).toBe(45);
    expect(frameTick(1, 60)).toBe(1);

    expect(frameTimestampUs(0, 30)).toBe(0);
    expect(frameTimestampUs(1, 30)).toBe(33_333);
    expect(frameTimestampUs(2, 30)).toBe(66_667);
    expect(frameTimestampUs(1, 60)).toBe(16_667);
    expect(frameDurationUs(30)).toBe(33_333);
    expect(frameDurationUs(60)).toBe(16_667);
  });

  it("sizes a snapshot record from the marble count", () => {
    expect(snapshotRecordBytes(1)).toBe(4 + 28);
    expect(snapshotRecordBytes(10)).toBe(4 + 10 * 7 * 4);
    expect(snapshotRecordBytes(10, true)).toBe(4 + 10 * 7 * 4 + 10 * 6 * 4);
  });
});

describe("parseTraceHeader", () => {
  it("reads every MST1 header field", () => {
    const header = parseTraceHeader(headerBytes({ marbleCount: 12, snapshotCount: 321 }));
    expect(header.magic).toBe(0x3154534d);
    expect(header.formatVersion).toBe(1);
    expect(header.dtNumerator).toBe(1);
    expect(header.dtDenominator).toBe(60);
    expect(header.marbleCount).toBe(12);
    expect(header.snapshotIntervalTicks).toBe(2);
    expect(header.snapshotCount).toBe(321);
    expect(header.simulationVersionCode).toBe(6);
    expect(header.seed).toBe(0x0123456789abcdefn);
    expect(header.metadataBytes).toBe(512);
    expect(header.eventCount).toBe(4);
  });

  it("rejects a short header", () => {
    expect(() => parseTraceHeader(new Uint8Array(12))).toThrow(/40/);
  });
});

describe("windowAllows", () => {
  const base = {
    inFlight: 0,
    outstandingBytes: 0,
    payloadBytes: 1000,
    bufferedBytes: 0,
  };

  it("limits in-flight frames, outstanding bytes and socket buffering", () => {
    expect(windowAllows(base)).toBe(true);
    expect(windowAllows({ ...base, inFlight: WINDOW_FRAMES })).toBe(false);
    expect(windowAllows({ ...base, outstandingBytes: WINDOW_BYTES - 1000 })).toBe(true);
    expect(windowAllows({ ...base, outstandingBytes: WINDOW_BYTES - 999 })).toBe(false);
    expect(windowAllows({ ...base, bufferedBytes: WS_BUFFERED_BYTES + 1 })).toBe(false);
  });

  it("honours a narrower advisory window", () => {
    expect(windowAllows({ ...base, outstandingBytes: 4000, windowBytes: 5000 })).toBe(true);
    expect(windowAllows({ ...base, outstandingBytes: 4000, windowBytes: 4999 })).toBe(false);
  });
});

describe("AckTracker", () => {
  it("tracks cumulative acknowledgements and outstanding bytes", () => {
    const tracker = new AckTracker(0);
    tracker.recordSent(0, 100);
    tracker.recordSent(1, 50);
    expect(tracker.inFlight).toBe(2);
    expect(tracker.outstandingBytes).toBe(150);
    expect(tracker.applyAck(1, 150)).toBeNull();
    expect(tracker.highestAcked).toBe(1);
    expect(tracker.inFlight).toBe(0);
    expect(tracker.outstandingBytes).toBe(0);
  });

  it("supports resumed sessions that start after frame zero", () => {
    const tracker = new AckTracker(5);
    tracker.recordSent(5, 80);
    expect(tracker.applyAck(4, 0)).toBeNull();
    expect(tracker.inFlight).toBe(1);
    expect(tracker.applyAck(5, 80)).toBeNull();
    expect(tracker.inFlight).toBe(0);
  });

  it("rejects regressions, premature acks and mismatched byte totals", () => {
    const tracker = new AckTracker(0);
    tracker.recordSent(0, 100);
    tracker.recordSent(1, 50);
    expect(tracker.applyAck(2, 150)).toMatch(/before it was sent/);
    expect(tracker.applyAck(1, 140)).toMatch(/the page sent 150/);
    expect(tracker.applyAck(1, 150)).toBeNull();
    expect(tracker.applyAck(0, 100)).toMatch(/regressed/);
  });

  it("rejects non-integer acknowledgements and out-of-order sends", () => {
    const tracker = new AckTracker(0);
    expect(tracker.applyAck(0.5, 0)).toMatch(/non-integer/);
    tracker.recordSent(0, 10);
    expect(() => tracker.recordSent(2, 10)).toThrow(/out of order/);
  });
});

describe("Annex-B helpers", () => {
  it("detects start codes and NAL unit order", () => {
    const stream = annexB(
      { type: 7 },
      { type: 8, fourByte: true },
      { type: 5, fourByte: true },
      { type: 1 },
    );
    expect(isAnnexB(stream)).toBe(true);
    expect(annexBNalTypes(stream)).toEqual([7, 8, 5, 1]);
    expect(hasParameterSetsBeforeIdr(stream)).toBe(true);
  });

  it("rejects AVCC-style length-prefixed output", () => {
    const avcc = Uint8Array.from([0, 0, 0, 3, 0x67, 0xaa, 0xbb]);
    expect(isAnnexB(avcc)).toBe(false);
    expect(hasParameterSetsBeforeIdr(avcc)).toBe(false);
  });

  it("requires both SPS and PPS before the first IDR", () => {
    expect(hasParameterSetsBeforeIdr(annexB({ type: 7 }, { type: 5 }))).toBe(false);
    expect(hasParameterSetsBeforeIdr(annexB({ type: 8 }, { type: 5 }))).toBe(false);
    expect(hasParameterSetsBeforeIdr(annexB({ type: 1 }, { type: 5 }))).toBe(false);
  });
});
