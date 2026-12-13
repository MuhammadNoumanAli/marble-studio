import type { Vec3 } from "../simulation/arena.js";

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BINARY = 0x004e4942; // "BIN\0"
const MAX_TRIANGLES = 250_000;
const MAX_EXTENT = 120;

export interface GlbBounds {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  size: Vec3;
}

export interface GlbIssue {
  path: string;
  message: string;
  severity: "error" | "warning";
}

export interface GlbValidationReport {
  /** True when there are no error-severity issues. */
  valid: boolean;
  issues: GlbIssue[];
  glbVersion: number | null;
  assetVersion: string | null;
  generator: string | null;
  nodeCount: number;
  meshCount: number;
  primitiveCount: number;
  triangleCount: number;
  materialCount: number;
  animationCount: number;
  /** World-space bounds of every triangle primitive, in glTF units. */
  bounds: GlbBounds | null;
  byteLength: number;
}

type NumericArray = number[];

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  type?: string;
  count?: number;
  min?: NumericArray;
  max?: NumericArray;
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}

interface GltfMesh {
  primitives?: GltfPrimitive[];
}

interface GltfNode {
  mesh?: number;
  children?: number[];
  matrix?: NumericArray;
  translation?: NumericArray;
  rotation?: NumericArray;
  scale?: NumericArray;
}

interface GltfBuffer {
  uri?: string;
  byteLength?: number;
}

interface GltfJson {
  asset?: { version?: string; generator?: string };
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  materials?: unknown[];
  animations?: unknown[];
  buffers?: GltfBuffer[];
}

function issue(
  issues: GlbIssue[],
  path: string,
  message: string,
  severity: GlbIssue["severity"] = "error",
): void {
  issues.push({ path, message, severity });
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

function identity(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Column-major 4x4 multiply, matching the glTF matrix convention. */
export function multiplyMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[column * 4 + row] =
        a[row]! * b[column * 4]! +
        a[4 + row]! * b[column * 4 + 1]! +
        a[8 + row]! * b[column * 4 + 2]! +
        a[12 + row]! * b[column * 4 + 3]!;
    }
  }
  return out;
}

function fromTranslationRotationScale(node: GltfNode): number[] {
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];

  const x2 = x! + x!;
  const y2 = y! + y!;
  const z2 = z! + z!;
  const xx = x! * x2;
  const xy = x! * y2;
  const xz = x! * z2;
  const yy = y! * y2;
  const yz = y! * z2;
  const zz = z! * z2;
  const wx = w! * x2;
  const wy = w! * y2;
  const wz = w! * z2;

  return [
    (1 - (yy + zz)) * sx!,
    (xy + wz) * sx!,
    (xz - wy) * sx!,
    0,
    (xy - wz) * sy!,
    (1 - (xx + zz)) * sy!,
    (yz + wx) * sy!,
    0,
    (xz + wy) * sz!,
    (yz - wx) * sz!,
    (1 - (xx + yy)) * sz!,
    0,
    tx!,
    ty!,
    tz!,
    1,
  ];
}

function nodeMatrix(node: GltfNode): number[] {
  if (node.matrix && node.matrix.length === 16) {
    return node.matrix;
  }
  return fromTranslationRotationScale(node);
}

function transformPoint(matrix: readonly number[], x: number, y: number, z: number): Vec3 {
  return {
    x: matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
    y: matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
    z: matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
  };
}

class BoundsAccumulator {
  min: Vec3 | null = null;
  max: Vec3 | null = null;

  add(point: Vec3): void {
    if (!this.min || !this.max) {
      this.min = { ...point };
      this.max = { ...point };
      return;
    }
    this.min = {
      x: Math.min(this.min.x, point.x),
      y: Math.min(this.min.y, point.y),
      z: Math.min(this.min.z, point.z),
    };
    this.max = {
      x: Math.max(this.max.x, point.x),
      y: Math.max(this.max.y, point.y),
      z: Math.max(this.max.z, point.z),
    };
  }

  addAccessor(accessor: GltfAccessor, matrix: readonly number[]): void {
    const min = accessor.min;
    const max = accessor.max;
    if (!min || !max || min.length < 3 || max.length < 3) {
      return;
    }
    for (const x of [min[0]!, max[0]!]) {
      for (const y of [min[1]!, max[1]!]) {
        for (const z of [min[2]!, max[2]!]) {
          this.add(transformPoint(matrix, x, y, z));
        }
      }
    }
  }

  report(): GlbBounds | null {
    if (!this.min || !this.max) {
      return null;
    }
    return {
      min: this.min,
      max: this.max,
      center: {
        x: (this.min.x + this.max.x) / 2,
        y: (this.min.y + this.max.y) / 2,
        z: (this.min.z + this.max.z) / 2,
      },
      size: {
        x: this.max.x - this.min.x,
        y: this.max.y - this.min.y,
        z: this.max.z - this.min.z,
      },
    };
  }
}

function emptyReport(byteLength: number): GlbValidationReport {
  return {
    valid: false,
    issues: [],
    glbVersion: null,
    assetVersion: null,
    generator: null,
    nodeCount: 0,
    meshCount: 0,
    primitiveCount: 0,
    triangleCount: 0,
    materialCount: 0,
    animationCount: 0,
    bounds: null,
    byteLength,
  };
}

/**
 * Validates a binary glTF (GLB) container before it is accepted as a track
 * model. The report is actionable: every issue names the offending JSON path.
 * Only triangle primitives with POSITION accessor bounds are usable as a
 * collision box, so anything else is rejected up front.
 */
export function validateGlb(
  input: ArrayBuffer | Uint8Array | ArrayBufferView,
): GlbValidationReport {
  const bytes = toUint8(input);
  const report = emptyReport(bytes.byteLength);

  if (bytes.byteLength < 12) {
    issue(report.issues, "header", "File is shorter than the 12-byte GLB header.");
    return report;
  }

  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = header.getUint32(0, true);
  const version = header.getUint32(4, true);
  const declaredLength = header.getUint32(8, true);
  report.glbVersion = version;

  if (magic !== GLB_MAGIC) {
    issue(
      report.issues,
      "header.magic",
      "Not a GLB file: expected the magic bytes glTF. Re-export the model as binary glTF (.glb).",
    );
    return report;
  }
  if (version !== 2) {
    issue(
      report.issues,
      "header.version",
      `Unsupported GLB container version ${version}. Only glTF 2.0 (.glb) is supported.`,
    );
  }
  if (declaredLength !== bytes.byteLength) {
    issue(
      report.issues,
      "header.length",
      `Header declares ${declaredLength} bytes but the upload is ${bytes.byteLength} bytes. The file may be truncated.`,
    );
  }

  let offset = 12;
  let jsonChunk: Uint8Array | null = null;
  let binaryLength = 0;
  let chunkIndex = 0;
  while (offset + 8 <= bytes.byteLength) {
    const chunkLength = header.getUint32(offset, true);
    const chunkType = header.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
    if (dataEnd > bytes.byteLength) {
      issue(
        report.issues,
        `chunks[${chunkIndex}]`,
        `Chunk declares ${chunkLength} bytes but only ${bytes.byteLength - dataStart} remain. The file may be truncated.`,
      );
      break;
    }
    if (chunkType === CHUNK_JSON && chunkIndex === 0) {
      jsonChunk = bytes.subarray(dataStart, dataEnd);
    } else if (chunkType === CHUNK_JSON) {
      issue(report.issues, `chunks[${chunkIndex}]`, "Unexpected second JSON chunk.");
    } else if (chunkType === CHUNK_BINARY) {
      binaryLength = chunkLength;
    } else {
      issue(
        report.issues,
        `chunks[${chunkIndex}]`,
        `Unknown chunk type 0x${chunkType.toString(16)}; only JSON and BIN chunks are supported.`,
        "warning",
      );
    }
    offset = dataEnd + ((4 - (chunkLength % 4)) % 4);
    chunkIndex += 1;
  }

  if (!jsonChunk) {
    issue(report.issues, "chunks", "The GLB has no JSON chunk.");
    return report;
  }

  let gltf: GltfJson;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(jsonChunk);
    gltf = JSON.parse(text) as GltfJson;
  } catch (error) {
    issue(
      report.issues,
      "chunks[0]",
      `The JSON chunk is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return report;
  }

  if (!gltf.asset || typeof gltf.asset.version !== "string") {
    issue(report.issues, "asset.version", 'Missing glTF "asset.version"; expected "2.0".');
  } else {
    report.assetVersion = gltf.asset.version;
    if (!gltf.asset.version.startsWith("2.")) {
      issue(
        report.issues,
        "asset.version",
        `Asset version ${gltf.asset.version} is not supported; export glTF 2.0.`,
      );
    }
  }
  report.generator = gltf.asset?.generator ?? null;

  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];
  report.nodeCount = nodes.length;
  report.meshCount = meshes.length;
  report.materialCount = gltf.materials?.length ?? 0;
  report.animationCount = gltf.animations?.length ?? 0;

  for (const [index, buffer] of (gltf.buffers ?? []).entries()) {
    if (buffer.uri !== undefined) {
      issue(
        report.issues,
        `buffers[${index}].uri`,
        "External buffer URIs are not supported; embed the buffer in the .glb file.",
      );
    } else if (typeof buffer.byteLength === "number" && buffer.byteLength > binaryLength) {
      issue(
        report.issues,
        `buffers[${index}]`,
        `Buffer needs ${buffer.byteLength} bytes but the BIN chunk holds ${binaryLength}. The file is incomplete.`,
      );
    }
  }

  const bounds = new BoundsAccumulator();
  const visited = new Set<number>();

  const visitNode = (nodeIndex: number, parent: number[]): void => {
    if (visited.has(nodeIndex)) {
      issue(report.issues, `nodes[${nodeIndex}]`, "Node hierarchy contains a cycle.", "warning");
      return;
    }
    visited.add(nodeIndex);
    const node = nodes[nodeIndex];
    if (!node) {
      issue(report.issues, `nodes[${nodeIndex}]`, "Node references a missing index.");
      return;
    }
    const world = multiplyMat4(parent, nodeMatrix(node));

    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
      if (!mesh) {
        issue(report.issues, `nodes[${nodeIndex}].mesh`, `Mesh ${node.mesh} does not exist.`);
      } else {
        for (const [primitiveIndex, primitive] of (mesh.primitives ?? []).entries()) {
          const path = `meshes[${node.mesh}].primitives[${primitiveIndex}]`;
          report.primitiveCount += 1;
          const positionIndex = primitive.attributes?.POSITION;
          if (positionIndex === undefined) {
            issue(
              report.issues,
              `${path}.attributes.POSITION`,
              "Primitive has no POSITION attribute.",
            );
            continue;
          }
          const position = accessors[positionIndex];
          if (!position) {
            issue(
              report.issues,
              `${path}.attributes.POSITION`,
              `Accessor ${positionIndex} does not exist.`,
            );
            continue;
          }
          if (position.type !== "VEC3") {
            issue(
              report.issues,
              `${path}.attributes.POSITION`,
              `POSITION accessor type is ${position.type ?? "unknown"}; expected VEC3.`,
            );
          }
          if (!position.min || !position.max) {
            issue(
              report.issues,
              `accessors[${positionIndex}]`,
              "POSITION accessor is missing min/max, so collision bounds cannot be derived. Re-export with accessor bounds.",
            );
          } else {
            bounds.addAccessor(position, world);
          }

          const mode = primitive.mode ?? 4;
          let triangles = 0;
          if (mode === 4) {
            if (primitive.indices !== undefined) {
              const indices = accessors[primitive.indices];
              if (!indices || typeof indices.count !== "number") {
                issue(
                  report.issues,
                  `${path}.indices`,
                  `Index accessor ${primitive.indices} is invalid.`,
                );
              } else if (indices.count % 3 !== 0) {
                issue(
                  report.issues,
                  `${path}.indices`,
                  `Index count ${indices.count} is not divisible by 3.`,
                );
              } else {
                triangles = indices.count / 3;
              }
            } else if (typeof position.count === "number") {
              if (position.count % 3 !== 0) {
                issue(
                  report.issues,
                  `${path}`,
                  `Vertex count ${position.count} is not divisible by 3.`,
                );
              } else {
                triangles = position.count / 3;
              }
            }
          } else if (mode === 5 || mode === 6) {
            const count =
              primitive.indices !== undefined
                ? (accessors[primitive.indices]?.count ?? 0)
                : (position.count ?? 0);
            triangles = Math.max(0, count - 2);
            issue(
              report.issues,
              `${path}.mode`,
              `Primitive mode ${mode} (triangle ${mode === 5 ? "strip" : "fan"}) is uncommon; triangles are counted but may import differently.`,
              "warning",
            );
          } else {
            issue(
              report.issues,
              `${path}.mode`,
              `Primitive mode ${mode} is not triangles; it cannot become a collision mesh.`,
            );
          }
          report.triangleCount += triangles;
        }
      }
    }

    for (const child of node.children ?? []) {
      visitNode(child, world);
    }
  };

  const sceneIndex = gltf.scene ?? 0;
  const scene = gltf.scenes?.[sceneIndex];
  const roots =
    scene?.nodes && scene.nodes.length > 0 ? scene.nodes : nodes.map((_, index) => index);

  for (const root of roots) {
    visitNode(root, identity());
  }

  report.bounds = bounds.report();

  if (report.primitiveCount === 0) {
    issue(report.issues, "meshes", "The model contains no mesh primitives.");
  }
  if (report.triangleCount === 0) {
    issue(report.issues, "meshes", "The model contains no triangles.");
  }
  if (report.triangleCount > MAX_TRIANGLES) {
    issue(
      report.issues,
      "meshes",
      `The model has ${report.triangleCount} triangles; the limit is ${MAX_TRIANGLES}. Simplify it before importing.`,
    );
  }
  if (!report.bounds) {
    issue(report.issues, "meshes", "No POSITION accessor bounds were found.");
  } else {
    const size = report.bounds.size;
    if (Math.max(size.x, size.y, size.z) > MAX_EXTENT) {
      issue(
        report.issues,
        "meshes",
        `The model is ${Math.max(size.x, size.y, size.z).toFixed(1)} m wide; the limit is ${MAX_EXTENT} m. Scale it down before importing.`,
      );
    }
  }

  report.valid = report.issues.every((entry) => entry.severity !== "error");
  return report;
}

/** Human-readable summary used by API responses and the builder inspector. */
export function formatGlbIssues(report: GlbValidationReport): string {
  const errors = report.issues.filter((entry) => entry.severity === "error");
  return errors.map((entry) => `${entry.path}: ${entry.message}`).join("\n");
}
