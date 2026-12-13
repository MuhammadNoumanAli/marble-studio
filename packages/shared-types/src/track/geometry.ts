import type { Quat, Vec3 } from "../simulation/arena.js";
import type { TrackSegment, TrackSegmentType } from "../schemas/track.js";

/**
 * Deterministic geometry shared by the physics collider builder and the Three.js
 * preview. Everything here is pure math: no Three.js and no Rapier imports, so
 * the exact same triangles feed both engines.
 */
export interface GeometryData {
  positions: number[];
  indices: number[];
}

export type TrackColorRole = "surface" | "accent" | "hazard";

export interface SegmentMesh {
  id: string;
  geometry: GeometryData;
  colorRole: TrackColorRole;
}

interface ColliderBase {
  position: Vec3;
  rotation?: Quat;
  restitution?: number;
  friction?: number;
  sensor?: boolean;
}

export type SegmentCollider =
  | ({ shape: "cuboid"; halfExtents: Vec3 } & ColliderBase)
  | ({ shape: "cylinder"; radius: number; halfHeight: number } & ColliderBase)
  | ({ shape: "trimesh"; vertices: number[]; indices: number[] } & ColliderBase);

export interface SegmentBuild {
  id: string;
  type: TrackSegmentType;
  position: Vec3;
  rotation: Quat;
  meshes: SegmentMesh[];
  colliders: SegmentCollider[];
}

export const IDENTITY_QUAT: Quat = { x: 0, y: 0, z: 0, w: 1 };

export function yawToQuat(degrees: number): Quat {
  const half = (degrees * Math.PI) / 360;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

export function quatFromAxisAngle(axis: Vec3, radians: number): Quat {
  const length = Math.hypot(axis.x, axis.y, axis.z) || 1;
  const half = radians / 2;
  const scale = Math.sin(half) / length;
  return { x: axis.x * scale, y: axis.y * scale, z: axis.z * scale, w: Math.cos(half) };
}

export function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function vec(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return vec(a.x + b.x, a.y + b.y, a.z + b.z);
}

function scale(a: Vec3, factor: number): Vec3 {
  return vec(a.x * factor, a.y * factor, a.z * factor);
}

type Section = [Vec3, Vec3, Vec3, Vec3];

/** One quad from four corners; indices are appended in double-sided pairs. */
function addQuad(indices: number[], a: number, b: number, c: number, d: number): void {
  indices.push(a, b, c, a, c, d);
}

function addTriangle(indices: number[], a: number, b: number, c: number): void {
  indices.push(a, b, c);
}

/**
 * Builds a solid band from ordered cross-sections. Each section is
 * [topLeft, topRight, bottomRight, bottomLeft]. Sections connect in order; a
 * closed band connects the last section back to the first and adds no caps.
 */
function solidFromSections(sections: Section[], closed = false): GeometryData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const section of sections) {
    for (const point of section) {
      positions.push(point.x, point.y, point.z);
    }
  }

  const count = sections.length;
  const last = closed ? count : count - 1;
  for (let index = 0; index < last; index += 1) {
    const next = (index + 1) % count;
    const topLeft = index * 4;
    const topRight = index * 4 + 1;
    const bottomRight = index * 4 + 2;
    const bottomLeft = index * 4 + 3;
    const nextTopLeft = next * 4;
    const nextTopRight = next * 4 + 1;
    const nextBottomRight = next * 4 + 2;
    const nextBottomLeft = next * 4 + 3;

    // Top, bottom, left wall, right wall.
    addQuad(indices, topLeft, nextTopLeft, nextTopRight, topRight);
    addQuad(indices, bottomLeft, bottomRight, nextBottomRight, nextBottomLeft);
    addQuad(indices, topLeft, bottomLeft, nextBottomLeft, nextTopLeft);
    addQuad(indices, topRight, nextTopRight, nextBottomRight, bottomRight);
  }

  if (!closed && count > 1) {
    const start = 0;
    const end = (count - 1) * 4;
    addQuad(indices, start, start + 3, start + 2, start + 1);
    addQuad(indices, end, end + 1, end + 2, end + 3);
  }

  return { positions, indices };
}

function box(center: Vec3, size: Vec3, color: TrackColorRole = "surface", id = "box"): SegmentMesh {
  const hx = size.x / 2;
  const hy = size.y / 2;
  const hz = size.z / 2;
  const corners: Vec3[] = [
    vec(center.x - hx, center.y - hy, center.z - hz),
    vec(center.x + hx, center.y - hy, center.z - hz),
    vec(center.x + hx, center.y + hy, center.z - hz),
    vec(center.x - hx, center.y + hy, center.z - hz),
    vec(center.x - hx, center.y - hy, center.z + hz),
    vec(center.x + hx, center.y - hy, center.z + hz),
    vec(center.x + hx, center.y + hy, center.z + hz),
    vec(center.x - hx, center.y + hy, center.z + hz),
  ];
  const positions: number[] = [];
  for (const corner of corners) {
    positions.push(corner.x, corner.y, corner.z);
  }
  const indices = [
    0,
    2,
    1,
    0,
    3,
    2, // back
    4,
    5,
    6,
    4,
    6,
    7, // front
    0,
    4,
    7,
    0,
    7,
    3, // left
    1,
    2,
    6,
    1,
    6,
    5, // right
    0,
    1,
    5,
    0,
    5,
    4, // bottom
    3,
    7,
    6,
    3,
    6,
    2, // top
  ];
  return { id, geometry: { positions, indices }, colorRole: color };
}

function cylinder(
  center: Vec3,
  radius: number,
  height: number,
  segments = 32,
  color: TrackColorRole = "surface",
  id = "cylinder",
): SegmentMesh {
  return {
    id,
    geometry: buildCylinderGeometry(center, radius, height, segments),
    colorRole: color,
  };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}

function normalize(a: Vec3): Vec3 {
  const length = Math.hypot(a.x, a.y, a.z) || 1;
  return vec(a.x / length, a.y / length, a.z / length);
}

function horizontalSide(tangent: Vec3, halfWidth: number): Vec3 {
  const side = normalize(cross(tangent, vec(0, 1, 0)));
  return scale(side, halfWidth);
}

function ribbon(
  points: Vec3[],
  halfWidths: Vec3[],
  thickness: number,
  closed = false,
  color: TrackColorRole = "surface",
  id = "ribbon",
): SegmentMesh {
  const sections: Section[] = points.map((point, index) => {
    const side = halfWidths[index] ?? vec(0, 0, 0);
    const drop = vec(0, thickness, 0);
    const topLeft = add(point, scale(side, -1));
    const topRight = add(point, side);
    const bottomRight = add(topRight, scale(drop, -1));
    const bottomLeft = add(topLeft, scale(drop, -1));
    return [topLeft, topRight, bottomRight, bottomLeft];
  });
  return {
    id,
    geometry: solidFromSections(sections, closed),
    colorRole: color,
  };
}

function arcPoints(radius: number, angleDegrees: number, steps: number): Vec3[] {
  const points: Vec3[] = [];
  const angle = (angleDegrees * Math.PI) / 180;
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const theta = angle * t;
    points.push(vec(radius * Math.sin(theta), 0, radius * (1 - Math.cos(theta))));
  }
  return points;
}

function spiralSections(
  radiusStart: number,
  radiusEnd: number,
  height: number,
  turns: number,
  halfWidth: number,
  thickness: number,
): Section[] {
  const steps = Math.max(24, Math.round(turns * 48));
  const sections: Section[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const theta = turns * Math.PI * 2 * t;
    const radius = radiusStart + (radiusEnd - radiusStart) * t;
    const point = vec(radius * Math.cos(theta), height * t, radius * Math.sin(theta));
    const tangent = normalize(
      vec(
        ((radiusEnd - radiusStart) * Math.cos(theta)) / Math.max(0.01, turns * Math.PI * 2) -
          radius * Math.sin(theta),
        height / Math.max(0.01, turns * Math.PI * 2),
        ((radiusEnd - radiusStart) * Math.sin(theta)) / Math.max(0.01, turns * Math.PI * 2) +
          radius * Math.cos(theta),
      ),
    );
    const side = scale(horizontalSide(tangent, halfWidth), 1);
    const topLeft = add(point, scale(side, -1));
    const topRight = add(point, side);
    const bottomRight = vec(topRight.x, topRight.y - thickness, topRight.z);
    const bottomLeft = vec(topLeft.x, topLeft.y - thickness, topLeft.z);
    sections.push([topLeft, topRight, bottomRight, bottomLeft]);
  }
  return sections;
}

function loopSections(radius: number, width: number, thickness: number): Section[] {
  const steps = 72;
  const sections: Section[] = [];
  for (let index = 0; index < steps; index += 1) {
    const theta = (index / steps) * Math.PI * 2;
    const radial = vec(Math.cos(theta), Math.sin(theta), 0);
    const center = vec(radius * Math.cos(theta), radius + radius * Math.sin(theta), 0);
    const topLeft = add(add(center, vec(0, 0, -width / 2)), scale(radial, -thickness));
    const topRight = add(add(center, vec(0, 0, width / 2)), scale(radial, -thickness));
    const bottomRight = add(center, vec(0, 0, width / 2));
    const bottomLeft = add(center, vec(0, 0, -width / 2));
    sections.push([topLeft, topRight, bottomRight, bottomLeft]);
  }
  return sections;
}

export interface FunnelGeometry {
  geometry: GeometryData;
  radiusTop: number;
  radiusBottom: number;
  height: number;
}

/** Open conical shell with thickness, used by the funnel segment and obstacle. */
export function buildFunnelGeometry(
  topRadius: number,
  bottomRadius: number,
  height: number,
  thickness: number,
  segments = 40,
): FunnelGeometry {
  const innerTop = Math.max(0.05, topRadius - thickness);
  const innerBottom = Math.max(0.02, bottomRadius - thickness);
  const positions: number[] = [];
  const indices: number[] = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    positions.push(
      topRadius * cos,
      height,
      topRadius * sin,
      bottomRadius * cos,
      0,
      bottomRadius * sin,
      innerTop * cos,
      height,
      innerTop * sin,
      innerBottom * cos,
      0,
      innerBottom * sin,
    );
  }
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    const outerTop = index * 4;
    const outerBottom = index * 4 + 1;
    const innerTop = index * 4 + 2;
    const innerBottom = index * 4 + 3;
    const nextOuterTop = next * 4;
    const nextOuterBottom = next * 4 + 1;
    const nextInnerTop = next * 4 + 2;
    const nextInnerBottom = next * 4 + 3;
    addQuad(indices, outerTop, outerBottom, nextOuterBottom, nextOuterTop);
    addQuad(indices, innerTop, nextInnerTop, nextInnerBottom, innerBottom);
    addQuad(indices, outerTop, nextOuterTop, nextInnerTop, innerTop);
    addQuad(indices, outerBottom, innerBottom, nextInnerBottom, nextOuterBottom);
  }
  return {
    geometry: { positions, indices },
    radiusTop: topRadius,
    radiusBottom: bottomRadius,
    height,
  };
}

function mesh(
  id: string,
  geometry: GeometryData,
  colorRole: TrackColorRole = "surface",
): SegmentMesh {
  return { id, geometry, colorRole };
}

function buildStraight(segment: Extract<TrackSegment, { type: "straight" }>): SegmentBuild {
  const { length, width, thickness } = segment.parameters;
  const points = [vec(0, 0, 0), vec(length, 0, 0)];
  const side = vec(0, 0, width / 2);
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [ribbon(points, [side, side], thickness, false, "surface", segment.id)],
    colliders: [
      {
        shape: "cuboid",
        position: vec(length / 2, -thickness / 2, 0),
        halfExtents: vec(length / 2, thickness / 2, width / 2),
      },
    ],
  };
}

function buildCurve(segment: Extract<TrackSegment, { type: "curve" }>): SegmentBuild {
  const { radius, angleDegrees, width, thickness } = segment.parameters;
  const points = arcPoints(radius, angleDegrees, 32);
  const sides: Vec3[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const prev = points[Math.max(0, index - 1)]!;
    const next = points[Math.min(points.length - 1, index + 1)]!;
    const tangent = normalize(vec(next.x - prev.x, 0, next.z - prev.z));
    sides.push(horizontalSide(tangent, width / 2));
  }
  const geometry = ribbon(points, sides, thickness).geometry;
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [mesh(segment.id, geometry, "surface")],
    colliders: [
      {
        shape: "trimesh",
        position: vec(0, 0, 0),
        vertices: geometry.positions,
        indices: geometry.indices,
      },
    ],
  };
}

function buildSpiral(segment: Extract<TrackSegment, { type: "spiral" }>): SegmentBuild {
  const { radiusStart, radiusEnd, height, turns, width, thickness } = segment.parameters;
  const sections = spiralSections(radiusStart, radiusEnd, height, turns, width / 2, thickness);
  const geometry = solidFromSections(sections, false);
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [mesh(segment.id, geometry, "surface")],
    colliders: [
      {
        shape: "trimesh",
        position: vec(0, 0, 0),
        vertices: geometry.positions,
        indices: geometry.indices,
      },
    ],
  };
}

function buildFunnel(segment: Extract<TrackSegment, { type: "funnel" }>): SegmentBuild {
  const { topRadius, bottomRadius, height, thickness } = segment.parameters;
  const funnel = buildFunnelGeometry(topRadius, bottomRadius, height, thickness);
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [mesh(segment.id, funnel.geometry, "surface")],
    colliders: [
      {
        shape: "trimesh",
        position: vec(0, 0, 0),
        vertices: funnel.geometry.positions,
        indices: funnel.geometry.indices,
      },
    ],
  };
}

function buildSlope(segment: Extract<TrackSegment, { type: "slope" }>): SegmentBuild {
  const { length, width, height, thickness } = segment.parameters;
  const halfLength = length / 2;
  const start = vec(-halfLength, 0, 0);
  const end = vec(halfLength, height, 0);
  const side = vec(0, 0, width / 2);
  const sections: Section[] = [
    [
      add(start, scale(side, -1)),
      add(start, side),
      add(add(start, side), vec(0, -thickness, 0)),
      add(add(start, scale(side, -1)), vec(0, -thickness, 0)),
    ],
    [
      add(end, scale(side, -1)),
      add(end, side),
      add(add(end, side), vec(0, -thickness, 0)),
      add(add(end, scale(side, -1)), vec(0, -thickness, 0)),
    ],
  ];
  const geometry = solidFromSections(sections, false);
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [mesh(segment.id, geometry, "surface")],
    colliders: [
      {
        shape: "trimesh",
        position: vec(0, 0, 0),
        vertices: geometry.positions,
        indices: geometry.indices,
      },
    ],
  };
}

function buildLoop(segment: Extract<TrackSegment, { type: "loop" }>): SegmentBuild {
  const { radius, width, thickness } = segment.parameters;
  const geometry = solidFromSections(loopSections(radius, width, thickness), true);
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [mesh(segment.id, geometry, "accent")],
    colliders: [
      {
        shape: "trimesh",
        position: vec(0, 0, 0),
        vertices: geometry.positions,
        indices: geometry.indices,
      },
    ],
  };
}

function buildBridge(segment: Extract<TrackSegment, { type: "bridge" }>): SegmentBuild {
  const { length, width, height, deckThickness, pillarWidth } = segment.parameters;
  const deckY = height - deckThickness / 2;
  const meshes: SegmentMesh[] = [
    box(vec(0, deckY, 0), vec(length, deckThickness, width), "surface", `${segment.id}-deck`),
  ];
  const colliders: SegmentCollider[] = [
    {
      shape: "cuboid",
      position: vec(0, deckY, 0),
      halfExtents: vec(length / 2, deckThickness / 2, width / 2),
    },
  ];
  const pillarHalf = pillarWidth / 2;
  const pillarHeight = height - deckThickness;
  for (const x of [-length / 2 + pillarHalf, length / 2 - pillarHalf]) {
    for (const z of [-width / 2 + pillarHalf, width / 2 - pillarHalf]) {
      meshes.push(
        box(
          vec(x, pillarHeight / 2, z),
          vec(pillarWidth, pillarHeight, pillarWidth),
          "accent",
          `${segment.id}-pillar-${x}-${z}`,
        ),
      );
      colliders.push({
        shape: "cuboid",
        position: vec(x, pillarHeight / 2, z),
        halfExtents: vec(pillarHalf, pillarHeight / 2, pillarHalf),
      });
    }
  }
  for (const z of [-width / 2 + 0.08, width / 2 - 0.08]) {
    meshes.push(
      box(vec(0, height + 0.32, z), vec(length, 0.14, 0.14), "hazard", `${segment.id}-rail-${z}`),
    );
    // Rails are physical: a marble that reaches the deck edge must bounce back
    // instead of rolling through a visual-only barrier.
    colliders.push({
      shape: "cuboid",
      position: vec(0, height + 0.32, z),
      halfExtents: vec(length / 2, 0.07, 0.07),
    });
  }
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes,
    colliders,
  };
}

function buildStartGate(segment: Extract<TrackSegment, { type: "start-gate" }>): SegmentBuild {
  const { width, height, postSize, depth } = segment.parameters;
  const meshes: SegmentMesh[] = [];
  const colliders: SegmentCollider[] = [];
  for (const x of [-width / 2, width / 2]) {
    meshes.push(
      box(vec(x, height / 2, 0), vec(postSize, height, depth), "accent", `${segment.id}-post-${x}`),
    );
    colliders.push({
      shape: "cuboid",
      position: vec(x, height / 2, 0),
      halfExtents: vec(postSize / 2, height / 2, depth / 2),
    });
  }
  meshes.push(
    box(
      vec(0, height + postSize / 2, 0),
      vec(width + postSize, postSize, depth),
      "hazard",
      `${segment.id}-beam`,
    ),
  );
  colliders.push({
    shape: "cuboid",
    position: vec(0, height + postSize / 2, 0),
    halfExtents: vec((width + postSize) / 2, postSize / 2, depth / 2),
  });
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes,
    colliders,
  };
}

function buildFinishLine(segment: Extract<TrackSegment, { type: "finish-line" }>): SegmentBuild {
  const { width, depth, height } = segment.parameters;
  const meshes: SegmentMesh[] = [
    box(vec(0, height / 2, 0), vec(width, height, depth), "surface", `${segment.id}-base`),
  ];
  const columns = 8;
  const rows = 2;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      meshes.push(
        box(
          vec(
            -width / 2 + (column + 0.5) * (width / columns),
            height + 0.002,
            -depth / 2 + (row + 0.5) * (depth / rows),
          ),
          vec(width / columns, 0.004, depth / rows),
          (row + column) % 2 === 0 ? "accent" : "hazard",
          `${segment.id}-tile-${row}-${column}`,
        ),
      );
    }
  }
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes,
    colliders: [
      {
        shape: "cuboid",
        position: vec(0, height / 2, 0),
        halfExtents: vec(width / 2, height / 2, depth / 2),
        sensor: true,
      },
    ],
  };
}

function buildEliminationZone(
  segment: Extract<TrackSegment, { type: "elimination-zone" }>,
): SegmentBuild {
  const { radius, height } = segment.parameters;
  return {
    id: segment.id,
    type: segment.type,
    position: segment.position,
    rotation: yawToQuat(segment.rotationYawDegrees),
    meshes: [cylinder(vec(0, height / 2, 0), radius, height, 40, "hazard", segment.id)],
    colliders: [
      {
        shape: "cylinder",
        position: vec(0, height / 2, 0),
        radius,
        halfHeight: height / 2,
        sensor: true,
      },
    ],
  };
}

export function buildTrackSegment(segment: TrackSegment): SegmentBuild {
  switch (segment.type) {
    case "straight":
      return buildStraight(segment);
    case "curve":
      return buildCurve(segment);
    case "spiral":
      return buildSpiral(segment);
    case "funnel":
      return buildFunnel(segment);
    case "slope":
      return buildSlope(segment);
    case "loop":
      return buildLoop(segment);
    case "bridge":
      return buildBridge(segment);
    case "start-gate":
      return buildStartGate(segment);
    case "finish-line":
      return buildFinishLine(segment);
    case "elimination-zone":
      return buildEliminationZone(segment);
  }
}

/** Small pure box helper for obstacle visuals that need triangle meshes. */
export function buildBoxGeometry(center: Vec3, size: Vec3): GeometryData {
  return box(center, size).geometry;
}

export function buildCylinderGeometry(
  center: Vec3,
  radius: number,
  height: number,
  segments = 32,
): GeometryData {
  const positions: number[] = [];
  const indices: number[] = [];
  const half = height / 2;
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2;
    const x = center.x + Math.cos(angle) * radius;
    const z = center.z + Math.sin(angle) * radius;
    positions.push(x, center.y - half, z, x, center.y + half, z);
  }
  const bottomCenter = positions.length / 3;
  positions.push(center.x, center.y - half, center.z);
  const topCenter = positions.length / 3;
  positions.push(center.x, center.y + half, center.z);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    const lower = index * 2;
    const upper = lower + 1;
    const nextLower = next * 2;
    const nextUpper = nextLower + 1;
    addQuad(indices, lower, nextLower, nextUpper, upper);
    addTriangle(indices, bottomCenter, nextLower, lower);
    addTriangle(indices, topCenter, upper, nextUpper);
  }
  return { positions, indices };
}

export function segmentLabel(type: TrackSegmentType): string {
  switch (type) {
    case "straight":
      return "Straight";
    case "curve":
      return "Curve";
    case "spiral":
      return "Spiral";
    case "funnel":
      return "Funnel";
    case "slope":
      return "Slope";
    case "loop":
      return "Loop";
    case "bridge":
      return "Bridge";
    case "start-gate":
      return "Start Gate";
    case "finish-line":
      return "Finish Line";
    case "elimination-zone":
      return "Elimination Zone";
  }
}

export { add, cross, normalize, scale, vec, cylinder };
