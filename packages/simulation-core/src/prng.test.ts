import { describe, expect, it } from "vitest";
import { parseSeed, seedToHex, SeededRandom } from "./prng.js";

describe("SeededRandom", () => {
  it("parses and round-trips 64-bit seeds", () => {
    const seed = parseSeed("0123456789abcdef");
    expect(seed).toBe(0x0123456789abcdefn);
    expect(seedToHex(seed)).toBe("0123456789abcdef");
    expect(parseSeed("81985529216486895")).toBe(seed);
    expect(parseSeed(seed)).toBe(seed);
  });

  it("rejects malformed or out-of-range seeds", () => {
    expect(() => parseSeed("not-a-seed")).toThrow();
    expect(() => parseSeed("0123456789abcde")).toThrow();
    expect(() => parseSeed(-1)).toThrow();
    expect(() => parseSeed(1n << 64n)).toThrow();
  });

  it("produces the same sequence for the same seed", () => {
    const first = new SeededRandom("deadbeefcafebabe");
    const second = new SeededRandom("deadbeefcafebabe");
    const left = Array.from({ length: 32 }, () => first.nextFloat());
    const right = Array.from({ length: 32 }, () => second.nextFloat());
    expect(left).toEqual(right);
    expect(left.every((value) => value >= 0 && value < 1)).toBe(true);
  });

  it("produces different sequences for different seeds", () => {
    const first = new SeededRandom("0000000000000001");
    const second = new SeededRandom("0000000000000002");
    expect(first.nextUint32()).not.toBe(second.nextUint32());
  });

  it("stays within a requested range", () => {
    const random = new SeededRandom("0123456789abcdef");
    for (let index = 0; index < 100; index += 1) {
      const value = random.nextRange(-0.5, 0.5);
      expect(value).toBeGreaterThanOrEqual(-0.5);
      expect(value).toBeLessThan(0.5);
    }
  });
});
