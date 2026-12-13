import { describe, expect, it } from "vitest";
import { SNAPSHOT_STRIDE } from "./snapshot.js";
import { TRACE_CHECKSUM_BYTES, TRACE_HEADER_BYTES, readTrace, TraceWriter } from "./trace.js";

function frame(marbleCount: number, tick: number): Float32Array {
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

describe("trace writer and reader", () => {
  it("round-trips frames and exposes header metadata", async () => {
    const writer = new TraceWriter({ marbleCount: 3, dtSeconds: 1 / 60 });
    for (let tick = 0; tick < 5; tick += 1) {
      writer.addFrame(frame(3, tick));
    }
    const artifact = await writer.finish();
    expect(artifact.frameCount).toBe(5);
    expect(artifact.durationTicks).toBe(4);
    expect(artifact.simulationMs).toBe(67);
    expect(artifact.checksum).toMatch(/^[0-9a-f]{64}$/);

    const parsed = await readTrace(artifact.bytes);
    expect(parsed.checksum).toBe(artifact.checksum);
    expect(parsed.marbleCount).toBe(3);
    expect(parsed.frameCount).toBe(5);
    expect(parsed.dtSeconds).toBeCloseTo(1 / 60, 6);
    expect(parsed.frames).toHaveLength(5 * 3 * SNAPSHOT_STRIDE);
    for (let marble = 0; marble < 3; marble += 1) {
      const last = (4 * 3 + marble) * SNAPSHOT_STRIDE;
      expect(parsed.frames[last]).toBeCloseTo(marble + 2, 6);
      expect(parsed.frames[last + 1]).toBeCloseTo(3.5, 6);
    }
  });

  it("produces the same checksum for identical frame sequences", async () => {
    const build = async () => {
      const writer = new TraceWriter({ marbleCount: 2 });
      writer.addFrame(frame(2, 0));
      writer.addFrame(frame(2, 1));
      return writer.finish();
    };
    const [first, second] = await Promise.all([build(), build()]);
    expect(second.checksum).toBe(first.checksum);
    expect(second.bytes).toEqual(first.bytes);
  });

  it("rejects a corrupted body and a truncated file", async () => {
    const writer = new TraceWriter({ marbleCount: 2 });
    writer.addFrame(frame(2, 0));
    writer.addFrame(frame(2, 1));
    const artifact = await writer.finish();

    const corrupted = new Uint8Array(artifact.bytes);
    corrupted[TRACE_HEADER_BYTES] = (corrupted[TRACE_HEADER_BYTES] ?? 0) ^ 0xff;
    await expect(readTrace(corrupted)).rejects.toThrow(/checksum does not match/);

    const truncated = artifact.bytes.subarray(0, artifact.bytes.byteLength - 1);
    await expect(readTrace(truncated)).rejects.toThrow(/length mismatch/);

    const footerMissing = artifact.bytes.subarray(
      0,
      artifact.bytes.byteLength - TRACE_CHECKSUM_BYTES,
    );
    await expect(readTrace(footerMissing)).rejects.toThrow(/length mismatch/);
  });

  it("rejects unknown magic and versions", async () => {
    const writer = new TraceWriter({ marbleCount: 1 });
    writer.addFrame(frame(1, 0));
    const artifact = await writer.finish();

    const badMagic = new Uint8Array(artifact.bytes);
    new DataView(badMagic.buffer).setUint32(0, 0x12345678, true);
    await expect(readTrace(badMagic)).rejects.toThrow(/magic/);

    const badVersion = new Uint8Array(artifact.bytes);
    new DataView(badVersion.buffer).setUint16(4, 99, true);
    await expect(readTrace(badVersion)).rejects.toThrow(/format version/);
  });

  it("requires at least one frame and full marble coverage", async () => {
    const writer = new TraceWriter({ marbleCount: 2 });
    await expect(writer.finish()).rejects.toThrow(/at least one frame/);
    expect(() => writer.addFrame(new Float32Array(SNAPSHOT_STRIDE))).toThrow(/too small/);
  });
});
