import { describe, expect, it } from "vitest";
import { canonicalHash, canonicalize, sha256Hex } from "./index";

describe("canonicalize", () => {
  it("sorts object keys recursively and keeps array order", () => {
    const input = { b: 2, a: { d: [3, 1], c: true } };
    expect(canonicalize(input)).toBe('{"a":{"c":true,"d":[3,1]},"b":2}');
  });

  it("normalizes negative zero and rejects non-finite numbers", () => {
    expect(canonicalize({ value: -0 })).toBe('{"value":0}');
    expect(() => canonicalize({ value: Number.POSITIVE_INFINITY })).toThrow(TypeError);
  });
});

describe("sha256Hex", () => {
  it("hashes a known vector", async () => {
    await expect(sha256Hex("abc")).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("derives the canonical config hash", async () => {
    await expect(canonicalHash({ b: [true, null], a: 1 })).resolves.toBe(
      "1cc69c7fa23616ca2ec3ee70d24390a6225c8832db8a4c814c7e0e7f942f8668",
    );
  });
});
