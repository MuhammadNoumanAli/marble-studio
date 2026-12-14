import type {
  CameraAnchor,
  CameraAspect,
  CameraEasing,
  CameraOverlays,
  CameraPose,
  CameraRig,
  CameraSequenceV1,
  CameraShot,
} from "@marble-studio/shared-types";
import { CAMERA_SEQUENCE_VERSION } from "@marble-studio/shared-types";

export interface CameraRigPreset {
  rig: CameraRig;
  label: string;
  description: string;
  anchor: CameraAnchor;
  pose: CameraPose;
}

const zeroOffset = { x: 0, y: 0, z: 0 } as const;

function pose(
  anchor: CameraAnchor,
  yawDeg: number,
  pitchDeg: number,
  distance: number,
  fov: number,
  marbleSeedIndex: number | null = null,
): CameraPose {
  return {
    anchor,
    marbleSeedIndex,
    yawDeg,
    pitchDeg,
    distance,
    zoom: 1,
    fov,
    targetOffset: { ...zeroOffset },
  };
}

export const CAMERA_RIG_PRESETS: Readonly<Record<CameraRig, CameraRigPreset>> = {
  stadium: {
    rig: "stadium",
    label: "Stadium",
    description: "High wide establishing shot around the track centre.",
    anchor: "field",
    pose: pose("field", -28, 30, 34, 46),
  },
  "top-down": {
    rig: "top-down",
    label: "Top down",
    description: "Near-vertical plan view of the whole field.",
    anchor: "field",
    pose: pose("field", 0, 84, 42, 40),
  },
  follow: {
    rig: "follow",
    label: "Follow leader",
    description: "Pursuit camera tracking whichever marble is leading.",
    anchor: "leader",
    pose: pose("leader", -22, 16, 10, 50),
  },
  "marble-tracking": {
    rig: "marble-tracking",
    label: "Marble tracking",
    description: "Close chase on one seeded marble.",
    anchor: "marble",
    pose: pose("marble", 14, 12, 6, 52, 0),
  },
  "finish-line": {
    rig: "finish-line",
    label: "Finish line",
    description: "Low view across the finish line for the arrival.",
    anchor: "finish",
    pose: pose("finish", -18, 15, 16, 44),
  },
  cinematic: {
    rig: "cinematic",
    label: "Cinematic",
    description: "Low, long-lens angle with a shallow field of view.",
    anchor: "field",
    pose: pose("field", -58, 8, 24, 36),
  },
  free: {
    rig: "free",
    label: "Free",
    description: "Hand-set orbit values with no follow behaviour.",
    anchor: "field",
    pose: pose("field", -10, 22, 28, 44),
  },
};

export const CAMERA_RIG_LABELS: Readonly<Record<CameraRig, string>> = Object.fromEntries(
  Object.entries(CAMERA_RIG_PRESETS).map(([key, preset]) => [key, preset.label]),
) as Record<CameraRig, string>;

export const CAMERA_EASING_LABELS: Readonly<Record<CameraEasing, string>> = {
  linear: "Linear",
  "ease-in": "Ease in",
  "ease-out": "Ease out",
  "ease-in-out": "Ease in-out",
  smoothstep: "Smoothstep",
};

export const CAMERA_ANCHOR_LABELS: Readonly<Record<CameraAnchor, string>> = {
  field: "Field centre",
  start: "Start gate",
  finish: "Finish line",
  leader: "Current leader",
  marble: "Seeded marble",
};

/** A fresh pose for a rig. Each call returns an independent object. */
export function rigPreset(rig: CameraRig, marbleSeedIndex = 0): CameraPose {
  const preset = CAMERA_RIG_PRESETS[rig];
  return {
    ...preset.pose,
    targetOffset: { ...preset.pose.targetOffset },
    marbleSeedIndex: preset.anchor === "marble" ? marbleSeedIndex : null,
  };
}

function shot(
  id: string,
  name: string,
  rig: CameraRig,
  durationSec: number,
  from: CameraPose,
  to: CameraPose,
  transition: CameraShot["transition"] = "smooth",
  easing: CameraEasing = "ease-in-out",
): CameraShot {
  return {
    id,
    name,
    rig,
    durationSec,
    easing,
    transition,
    transitionSec: transition === "smooth" ? 0.8 : 0,
    from,
    to,
  };
}

/**
 * Six-shot cinematic tour used when a race has no saved sequence. Durations
 * total 29 s; shorter races clamp playback at the trace end while the sequence
 * itself still round-trips unchanged.
 */
export function createDefaultCameraSequence(
  aspect: CameraAspect = "landscape",
  overlays: CameraOverlays = { title: true, leaderboard: true, eliminations: true },
): CameraSequenceV1 {
  return {
    version: CAMERA_SEQUENCE_VERSION,
    aspect,
    overlays: { ...overlays },
    shots: [
      shot(
        "shot-establish",
        "Establishing",
        "stadium",
        5,
        pose("field", -38, 26, 38, 46),
        pose("field", -18, 32, 30, 46),
        "cut",
      ),
      shot(
        "shot-overhead",
        "Overhead",
        "top-down",
        4,
        pose("field", 0, 78, 46, 40),
        pose("field", 0, 87, 38, 40),
      ),
      shot(
        "shot-follow",
        "Follow the leader",
        "follow",
        6,
        pose("leader", -28, 14, 13, 50),
        pose("leader", -14, 18, 8, 50),
      ),
      shot(
        "shot-tracking",
        "Marble close-up",
        "marble-tracking",
        4,
        pose("marble", -12, 10, 7, 52, 0),
        pose("marble", 18, 16, 5.5, 52, 0),
      ),
      shot(
        "shot-finish",
        "Finish line",
        "finish-line",
        5,
        pose("finish", -25, 18, 20, 44),
        pose("finish", 12, 10, 12, 44),
      ),
      shot(
        "shot-cinematic",
        "Cinematic close",
        "cinematic",
        5,
        pose("field", -62, 6, 26, 36),
        pose("field", -40, 12, 18, 40),
      ),
    ],
  };
}

/** A single editable shot for the timeline editor. */
export function createCameraShot(rig: CameraRig, id: string, name: string): CameraShot {
  const start = rigPreset(rig);
  const end: CameraPose = {
    ...start,
    targetOffset: { ...start.targetOffset },
    distance: Math.max(2, Math.round(start.distance * 0.8 * 10) / 10),
  };
  return shot(id, name, rig, 4, start, end, "smooth");
}

/** Returns an id that does not collide with an existing sequence. */
export function nextShotId(sequence: Pick<CameraSequenceV1, "shots">, prefix = "shot"): string {
  const used = new Set(sequence.shots.map((entry) => entry.id));
  let index = sequence.shots.length + 1;
  let candidate = `${prefix}-${index}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${prefix}-${index}`;
  }
  return candidate;
}
