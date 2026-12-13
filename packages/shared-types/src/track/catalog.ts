import { TrackSegmentSchema, type TrackSegment, type TrackSegmentType } from "../schemas/track.js";
import type { Vec3 } from "../simulation/arena.js";

export interface SegmentParameterField {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export interface SegmentDefinition {
  type: TrackSegmentType;
  label: string;
  description: string;
  defaults: Record<string, number>;
  fields: SegmentParameterField[];
}

const field = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  unit?: string,
): SegmentParameterField => ({ key, label, min, max, step, ...(unit ? { unit } : {}) });

export const SEGMENT_CATALOG: readonly SegmentDefinition[] = [
  {
    type: "straight",
    label: "Straight",
    description: "Flat running lane between two points.",
    defaults: { length: 6, width: 2, thickness: 0.3 },
    fields: [
      field("length", "Length", 1, 40, 0.5, "m"),
      field("width", "Width", 0.5, 10, 0.1, "m"),
      field("thickness", "Thickness", 0.05, 2, 0.05, "m"),
    ],
  },
  {
    type: "curve",
    label: "Curve",
    description: "Banked-free circular arc that turns the run.",
    defaults: { radius: 3.5, angleDegrees: 90, width: 2, thickness: 0.3 },
    fields: [
      field("radius", "Radius", 1, 20, 0.25, "m"),
      field("angleDegrees", "Angle", 15, 330, 5, "°"),
      field("width", "Width", 0.5, 10, 0.1, "m"),
      field("thickness", "Thickness", 0.05, 2, 0.05, "m"),
    ],
  },
  {
    type: "spiral",
    label: "Spiral",
    description: "Helical descent from a wide entry to a narrow exit.",
    defaults: {
      radiusStart: 2.2,
      radiusEnd: 4.4,
      height: 2.4,
      turns: 1.5,
      width: 1.5,
      thickness: 0.22,
    },
    fields: [
      field("radiusStart", "Start radius", 1, 12, 0.25, "m"),
      field("radiusEnd", "End radius", 1, 12, 0.25, "m"),
      field("height", "Height", 0.5, 10, 0.25, "m"),
      field("turns", "Turns", 0.25, 4, 0.25),
      field("width", "Width", 0.5, 6, 0.1, "m"),
      field("thickness", "Thickness", 0.05, 2, 0.05, "m"),
    ],
  },
  {
    type: "funnel",
    label: "Funnel",
    description: "Open cone that collects marbles toward a narrow throat.",
    defaults: { topRadius: 2.4, bottomRadius: 0.7, height: 2, thickness: 0.18 },
    fields: [
      field("topRadius", "Top radius", 1, 8, 0.2, "m"),
      field("bottomRadius", "Bottom radius", 0.2, 8, 0.1, "m"),
      field("height", "Height", 0.5, 8, 0.2, "m"),
      field("thickness", "Thickness", 0.05, 1, 0.05, "m"),
    ],
  },
  {
    type: "slope",
    label: "Slope",
    description: "Ramp that lifts the run by a fixed height.",
    defaults: { length: 6, width: 2.4, height: 1.6, thickness: 0.28 },
    fields: [
      field("length", "Length", 1, 40, 0.5, "m"),
      field("width", "Width", 0.5, 10, 0.1, "m"),
      field("height", "Rise", 0.2, 10, 0.1, "m"),
      field("thickness", "Thickness", 0.05, 2, 0.05, "m"),
    ],
  },
  {
    type: "loop",
    label: "Loop",
    description: "Vertical loop that wraps around the run direction.",
    defaults: { radius: 2.2, width: 1.2, thickness: 0.18 },
    fields: [
      field("radius", "Radius", 1, 8, 0.2, "m"),
      field("width", "Width", 0.4, 4, 0.1, "m"),
      field("thickness", "Thickness", 0.05, 1, 0.05, "m"),
    ],
  },
  {
    type: "bridge",
    label: "Bridge",
    description: "Raised deck on four pillars with low rails.",
    defaults: { length: 7, width: 2, height: 1.6, deckThickness: 0.28, pillarWidth: 0.35 },
    fields: [
      field("length", "Length", 2, 20, 0.5, "m"),
      field("width", "Width", 0.8, 8, 0.2, "m"),
      field("height", "Height", 0.4, 8, 0.2, "m"),
      field("deckThickness", "Deck thickness", 0.1, 1.5, 0.05, "m"),
      field("pillarWidth", "Pillar width", 0.15, 1.5, 0.05, "m"),
    ],
  },
  {
    type: "start-gate",
    label: "Start Gate",
    description: "Two posts and a beam marking the release point.",
    defaults: { width: 4, height: 2.6, postSize: 0.3, depth: 0.5 },
    fields: [
      field("width", "Width", 1.5, 12, 0.5, "m"),
      field("height", "Height", 1.5, 8, 0.2, "m"),
      field("postSize", "Post size", 0.12, 1, 0.02, "m"),
      field("depth", "Depth", 0.2, 2, 0.05, "m"),
    ],
  },
  {
    type: "finish-line",
    label: "Finish Line",
    description: "Checker plate used by finish-line races.",
    defaults: { width: 4.5, depth: 1.4, height: 0.08 },
    fields: [
      field("width", "Width", 1.5, 14, 0.5, "m"),
      field("depth", "Depth", 0.4, 6, 0.1, "m"),
      field("height", "Height", 0.02, 1, 0.02, "m"),
    ],
  },
  {
    type: "elimination-zone",
    label: "Elimination Zone",
    description: "Sensor disc that marks an elimination area.",
    defaults: { radius: 1.6, height: 0.2 },
    fields: [
      field("radius", "Radius", 0.5, 10, 0.1, "m"),
      field("height", "Height", 0.05, 2, 0.05, "m"),
    ],
  },
];

const SEGMENT_MAP = new Map(SEGMENT_CATALOG.map((entry) => [entry.type, entry]));

export function getSegmentDefinition(type: TrackSegmentType): SegmentDefinition {
  const definition = SEGMENT_MAP.get(type);
  if (!definition) {
    throw new RangeError(`Unknown track segment type: ${type}`);
  }
  return definition;
}

export function createTrackSegment(
  type: TrackSegmentType,
  id: string,
  position: Vec3 = { x: 0, y: 0, z: 0 },
): TrackSegment {
  const definition = getSegmentDefinition(type);
  return TrackSegmentSchema.parse({
    id,
    type,
    position,
    rotationYawDegrees: 0,
    parameters: definition.defaults,
  });
}

/** Stable, human-readable id that does not collide with existing element ids. */
export function nextElementId(prefix: string, existingIds: Iterable<string>): string {
  const used = new Set(existingIds);
  let index = 1;
  while (used.has(`${prefix}-${index}`)) {
    index += 1;
  }
  return `${prefix}-${index}`;
}

/**
 * Snaps a scalar to a builder grid. Non-positive steps disable snapping.
 * The result is rounded to 6 decimals so 0.1 grids never surface float dust.
 */
export function snapToStep(value: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) {
    return value;
  }
  return Math.round(Math.round(value / step) * step * 1e6) / 1e6;
}

export function snapPosition(position: Vec3, step: number): Vec3 {
  return {
    x: snapToStep(position.x, step),
    y: snapToStep(position.y, step),
    z: snapToStep(position.z, step),
  };
}

export function nextElementNumber(existingIds: Iterable<string>): number {
  let highest = 0;
  for (const id of existingIds) {
    const match = /-(\d+)$/.exec(id);
    if (match) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  return highest + 1;
}
