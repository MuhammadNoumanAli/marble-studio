import { describe, expect, it } from "vitest";
import { formatGlbIssues, MAX_GLB_BYTES, validateGlb } from "./glb.js";

interface GlbOptions {
  binLength?: number;
  magic?: number;
  version?: number;
  lengthDelta?: number;
  rawJson?: string;
}

function buildGlb(json: unknown, options: GlbOptions = {}): Uint8Array {
  const encoder = new TextEncoder();
  const text = options.rawJson ?? JSON.stringify(json);
  const jsonBytes = encoder.encode(text);
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonLength = jsonBytes.length + jsonPad;

  const binLength = options.binLength ?? 56;
  const binPad = (4 - (binLength % 4)) % 4;
  const hasBin = binLength > 0;
  const total = 12 + 8 + jsonLength + (hasBin ? 8 + binLength + binPad : 0);

  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, options.magic ?? 0x46546c67, true);
  view.setUint32(4, options.version ?? 2, true);
  view.setUint32(8, total + (options.lengthDelta ?? 0), true);

  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);
  for (let index = 0; index < jsonPad; index += 1) {
    bytes[20 + jsonBytes.length + index] = 0x20;
  }

  if (hasBin) {
    const binStart = 20 + jsonLength;
    view.setUint32(binStart, binLength, true);
    view.setUint32(binStart + 4, 0x004e4942, true);
  }
  return bytes;
}

function validJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    asset: { version: "2.0", generator: "marble-studio-test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 2, 3],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    buffers: [{ byteLength: 56 }],
    ...overrides,
  };
}

describe("validateGlb", () => {
  it("accepts a triangle mesh with accessor bounds", () => {
    const report = validateGlb(buildGlb(validJson()));
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.triangleCount).toBe(1);
    expect(report.primitiveCount).toBe(1);
    expect(report.assetVersion).toBe("2.0");
    expect(report.generator).toBe("marble-studio-test");
    expect(report.bounds?.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(report.bounds?.max).toEqual({ x: 1, y: 2, z: 3 });
    expect(report.bounds?.size).toEqual({ x: 1, y: 2, z: 3 });
  });

  it("applies node translation to the reported bounds", () => {
    const report = validateGlb(
      buildGlb(validJson({ nodes: [{ mesh: 0, translation: [10, -1, 2] }] })),
    );
    expect(report.valid).toBe(true);
    expect(report.bounds?.min).toEqual({ x: 10, y: -1, z: 2 });
    expect(report.bounds?.max).toEqual({ x: 11, y: 1, z: 5 });
  });

  it("rejects a non-GLB file with an actionable message", () => {
    const report = validateGlb(buildGlb(validJson(), { magic: 0x12345678 }));
    expect(report.valid).toBe(false);
    expect(report.issues[0]?.path).toBe("header.magic");
    expect(report.issues[0]?.message).toContain("expected the magic bytes glTF");
  });

  it("rejects a truncated file", () => {
    const bytes = buildGlb(validJson());
    const report = validateGlb(bytes.subarray(0, bytes.byteLength - 8));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.path === "header.length")).toBe(true);
  });

  it("rejects unsupported container versions", () => {
    const report = validateGlb(buildGlb(validJson(), { version: 1 }));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.message.includes("Only glTF 2.0"))).toBe(true);
  });

  it("rejects invalid JSON with the parser message", () => {
    const report = validateGlb(buildGlb(null, { rawJson: "{not json" }));
    expect(report.valid).toBe(false);
    expect(report.issues[0]?.message).toContain("not valid JSON");
  });

  it("names a missing POSITION attribute", () => {
    const json = validJson({
      meshes: [{ primitives: [{ attributes: {}, indices: 1 }] }],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (entry) =>
          entry.path === "meshes[0].primitives[0].attributes.POSITION" &&
          entry.message.includes("no POSITION"),
      ),
    ).toBe(true);
  });

  it("rejects accessors without min/max bounds", () => {
    const json = validJson({
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.message.includes("missing min/max"))).toBe(true);
  });

  it("rejects non-triangle primitives", () => {
    const json = validJson({
      meshes: [
        {
          primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 1 }],
        },
      ],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.message.includes("not triangles"))).toBe(true);
  });

  it("rejects external buffer URIs", () => {
    const json = validJson({ buffers: [{ uri: "model.bin", byteLength: 56 }] });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.path === "buffers[0].uri")).toBe(true);
  });

  it("rejects external image URIs but accepts embedded data URIs", () => {
    const external = validateGlb(
      buildGlb(validJson({ images: [{ uri: "https://example.com/albedo.png" }] })),
    );
    expect(external.valid).toBe(false);
    expect(external.issues.some((entry) => entry.path === "images[0].uri")).toBe(true);

    const embedded = validateGlb(
      buildGlb(
        validJson({
          images: [{ uri: "data:image/png;base64,AAAA", mimeType: "image/png" }],
        }),
      ),
    );
    expect(embedded.valid).toBe(true);
  });

  it("rejects buffer views that exceed the BIN chunk", () => {
    const json = validJson({
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 1000 },
        { buffer: 0, byteOffset: 36, byteLength: 6 },
      ],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(report.issues.some((entry) => entry.path === "bufferViews[0]")).toBe(true);
  });

  it("rejects accessors that do not fit their buffer view", () => {
    const json = validJson({
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 100,
          type: "VEC3",
          min: [0, 0, 0],
          max: [1, 2, 3],
        },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (entry) => entry.path === "accessors[0]" && entry.message.includes("buffer view holds"),
      ),
    ).toBe(true);
  });

  it("rejects misaligned accessors", () => {
    const json = validJson({
      bufferViews: [
        { buffer: 0, byteOffset: 2, byteLength: 36 },
        { buffer: 0, byteOffset: 40, byteLength: 6 },
      ],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (entry) => entry.path === "accessors[0]" && entry.message.includes("not aligned"),
      ),
    ).toBe(true);
  });

  it("rejects non-finite POSITION bounds", () => {
    const raw = JSON.stringify(validJson()).replace('"max":[1,2,3]', '"max":[1e400,2,3]');
    const report = validateGlb(buildGlb(null, { rawJson: raw }));
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (entry) => entry.path === "accessors[0]" && entry.message.includes("finite numbers"),
      ),
    ).toBe(true);
  });

  it("rejects non-finite node transforms", () => {
    const raw = JSON.stringify(validJson()).replace(
      '"nodes":[{"mesh":0}]',
      '"nodes":[{"mesh":0,"translation":[1e400,0,0]}]',
    );
    const report = validateGlb(buildGlb(null, { rawJson: raw }));
    expect(report.valid).toBe(false);
    expect(
      report.issues.some(
        (entry) => entry.path === "nodes[0]" && entry.message.includes("non-finite"),
      ),
    ).toBe(true);
  });

  it("rejects files above the byte cap", () => {
    const bytes = new Uint8Array(MAX_GLB_BYTES + 1);
    const report = validateGlb(bytes);
    expect(report.valid).toBe(false);
    expect(report.issues[0]?.path).toBe("header.length");
    expect(report.issues[0]?.message).toContain("limit");
  });

  it("formats only error issues for API responses", () => {
    const json = validJson({
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 5 }] }],
    });
    const report = validateGlb(buildGlb(json));
    expect(report.valid).toBe(true);
    expect(report.issues.every((entry) => entry.severity === "warning")).toBe(true);
    expect(formatGlbIssues(report)).toBe("");
  });
});
