import type {
  CameraAspect,
  CameraEasing,
  CameraPose,
  CameraRig,
  CameraSequenceV1,
  CameraShot,
  TrackConfigV1,
} from "@marble-studio/shared-types";
import { CAMERA_ASPECT_PRESETS } from "@marble-studio/shared-types";
import { PerspectiveCamera, Vector3 } from "three";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CameraAnchors {
  field: Vec3;
  start: Vec3;
  finish: Vec3;
}

export interface CameraFrameContext extends CameraAnchors {
  /** Marble positions indexed by seedIndex; null hides an unavailable slot. */
  marbles: readonly (Vec3 | null)[];
  leaderSeedIndex: number | null;
}

export interface CameraFrame {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number;
  shotIndex: number;
  shotId: string;
  rig: CameraRig;
  /** Seconds into the current shot. */
  localSeconds: number;
  /** Clamped timeline time used for this frame. */
  timeSeconds: number;
  /** True while the shot is still blending in from the previous shot. */
  inTransition: boolean;
}

export interface PointProjection {
  x: number;
  y: number;
  depth: number;
  inside: boolean;
}

const DEG = Math.PI / 180;
const UP: Vec3 = { x: 0, y: 1, z: 0 };

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, alpha: number): number {
  return a + (b - a) * alpha;
}

function lerpVec(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    z: lerp(a.z, b.z, alpha),
  };
}

export function easeCamera(easing: CameraEasing, alpha: number): number {
  const t = clamp(alpha, 0, 1);
  switch (easing) {
    case "linear":
      return t;
    case "ease-in":
      return t * t;
    case "ease-out":
      return 1 - (1 - t) * (1 - t);
    case "ease-in-out":
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    case "smoothstep":
      return t * t * (3 - 2 * t);
  }
}

export function sequenceDuration(sequence: Pick<CameraSequenceV1, "shots">): number {
  return sequence.shots.reduce((total, shot) => total + shot.durationSec, 0);
}

export function shotStartTimes(sequence: Pick<CameraSequenceV1, "shots">): number[] {
  const starts: number[] = [];
  let elapsed = 0;
  for (const shot of sequence.shots) {
    starts.push(elapsed);
    elapsed += shot.durationSec;
  }
  return starts;
}

export interface ActiveShot {
  index: number;
  shot: CameraShot;
  startSeconds: number;
  localSeconds: number;
}

/** The shot containing `timeSeconds`, clamped to the sequence bounds. */
export function findShot(
  sequence: Pick<CameraSequenceV1, "shots">,
  timeSeconds: number,
): ActiveShot | null {
  if (sequence.shots.length === 0) {
    return null;
  }
  const total = sequenceDuration(sequence);
  const time = clamp(timeSeconds, 0, total === 0 ? 0 : total);
  let start = 0;
  for (let index = 0; index < sequence.shots.length; index += 1) {
    const shot = sequence.shots[index]!;
    const end = start + shot.durationSec;
    if (time < end || index === sequence.shots.length - 1) {
      return {
        index,
        shot,
        startSeconds: start,
        localSeconds: clamp(time - start, 0, shot.durationSec),
      };
    }
    start = end;
  }
  return null;
}

function addOffset(anchor: Vec3, pose: CameraPose): Vec3 {
  return {
    x: anchor.x + pose.targetOffset.x,
    y: anchor.y + pose.targetOffset.y,
    z: anchor.z + pose.targetOffset.z,
  };
}

function validMarble(context: CameraFrameContext, seedIndex: number | null): Vec3 | null {
  if (seedIndex === null) {
    return null;
  }
  return context.marbles[seedIndex] ?? null;
}

/** Resolves a pose's look-at point at the current timeline context. */
export function resolveAnchorTarget(pose: CameraPose, context: CameraFrameContext): Vec3 {
  switch (pose.anchor) {
    case "field":
      return addOffset(context.field, pose);
    case "start":
      return addOffset(context.start, pose);
    case "finish":
      return addOffset(context.finish, pose);
    case "leader":
      return addOffset(validMarble(context, context.leaderSeedIndex) ?? context.field, pose);
    case "marble":
      return addOffset(validMarble(context, pose.marbleSeedIndex) ?? context.field, pose);
  }
}

function orbitPosition(pose: CameraPose, target: Vec3): Vec3 {
  const distance = pose.distance / pose.zoom;
  const pitch = pose.pitchDeg * DEG;
  const yaw = pose.yawDeg * DEG;
  const horizontal = Math.cos(pitch) * distance;
  return {
    x: target.x + horizontal * Math.sin(yaw),
    y: target.y + Math.sin(pitch) * distance,
    z: target.z + horizontal * Math.cos(yaw),
  };
}

interface ResolvedPose {
  position: Vec3;
  target: Vec3;
  fov: number;
}

function resolvePose(pose: CameraPose, context: CameraFrameContext): ResolvedPose {
  const target = resolveAnchorTarget(pose, context);
  return { position: orbitPosition(pose, target), target, fov: pose.fov };
}

export function interpolatePose(from: CameraPose, to: CameraPose, alpha: number): CameraPose {
  return {
    anchor: alpha < 0.5 ? from.anchor : to.anchor,
    marbleSeedIndex: alpha < 0.5 ? from.marbleSeedIndex : to.marbleSeedIndex,
    yawDeg: lerp(from.yawDeg, to.yawDeg, alpha),
    pitchDeg: lerp(from.pitchDeg, to.pitchDeg, alpha),
    distance: lerp(from.distance, to.distance, alpha),
    zoom: lerp(from.zoom, to.zoom, alpha),
    fov: lerp(from.fov, to.fov, alpha),
    targetOffset: lerpVec(from.targetOffset, to.targetOffset, alpha),
  };
}

/**
 * Deterministic camera evaluation. The same sequence, time and context always
 * produce the same frame, in preview and in the future render runtime. Time is
 * absolute sequence seconds, never a frame counter.
 */
export function evaluateCamera(
  sequence: Pick<CameraSequenceV1, "shots">,
  timeSeconds: number,
  context: CameraFrameContext,
): CameraFrame | null {
  const active = findShot(sequence, timeSeconds);
  if (!active) {
    return null;
  }
  const { shot } = active;
  const progress = clamp(active.localSeconds / Math.max(shot.durationSec, 1e-6), 0, 1);
  const pose = interpolatePose(shot.from, shot.to, easeCamera(shot.easing, progress));
  let resolved = resolvePose(pose, context);
  let inTransition = false;

  if (
    active.index > 0 &&
    shot.transition === "smooth" &&
    shot.transitionSec > 0 &&
    active.localSeconds < shot.transitionSec
  ) {
    const previous = sequence.shots[active.index - 1]!;
    const previousFrame = resolvePose(previous.to, context);
    const blend = easeCamera("smoothstep", active.localSeconds / shot.transitionSec);
    resolved = {
      position: lerpVec(previousFrame.position, resolved.position, blend),
      target: lerpVec(previousFrame.target, resolved.target, blend),
      fov: lerp(previousFrame.fov, resolved.fov, blend),
    };
    inTransition = active.localSeconds < shot.transitionSec - 1e-9;
  }

  return {
    position: resolved.position,
    target: resolved.target,
    up: { ...UP },
    fov: resolved.fov,
    shotIndex: active.index,
    shotId: shot.id,
    rig: shot.rig,
    localSeconds: active.localSeconds,
    timeSeconds: clamp(timeSeconds, 0, sequenceDuration(sequence)),
    inTransition,
  };
}

/**
 * Projects a world point through the evaluated frame. `margin` is the safe
 * fraction of the viewport that the subject must stay inside.
 */
export function projectPoint(
  frame: Pick<CameraFrame, "position" | "target" | "up" | "fov">,
  point: Vec3,
  aspect: CameraAspect = "landscape",
  margin = 0.92,
): PointProjection {
  const camera = new PerspectiveCamera(frame.fov, CAMERA_ASPECT_PRESETS[aspect].aspect, 0.1, 500);
  camera.position.set(frame.position.x, frame.position.y, frame.position.z);
  camera.up.set(frame.up.x, frame.up.y, frame.up.z);
  camera.lookAt(frame.target.x, frame.target.y, frame.target.z);
  camera.updateMatrixWorld(true);
  const projected = new Vector3(point.x, point.y, point.z).project(camera);
  const inside =
    Number.isFinite(projected.x) &&
    Number.isFinite(projected.y) &&
    Number.isFinite(projected.z) &&
    projected.z > -1 &&
    projected.z < 1 &&
    Math.abs(projected.x) <= margin &&
    Math.abs(projected.y) <= margin;
  return { x: projected.x, y: projected.y, depth: projected.z, inside };
}

/**
 * Anchors derived from a saved track. Positions use segment transform origins;
 * the offsets lift the look-at point above the floor so the camera does not
 * stare at the surface. With no segments the arena origin is used.
 */
export function trackCameraAnchors(track: Pick<TrackConfigV1, "segments">): CameraAnchors {
  if (track.segments.length === 0) {
    const origin = { x: 0, y: 1, z: 0 };
    return { field: { ...origin }, start: { ...origin }, finish: { ...origin } };
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const segment of track.segments) {
    x += segment.position.x;
    y += segment.position.y;
    z += segment.position.z;
  }
  const count = track.segments.length;
  const field = { x: x / count, y: y / count + 1.4, z: z / count };
  const startSegment =
    track.segments.find((segment) => segment.type === "start-gate") ?? track.segments[0]!;
  const finishSegment =
    track.segments.find((segment) => segment.type === "finish-line") ?? track.segments[0]!;
  return {
    field,
    start: {
      x: startSegment.position.x,
      y: startSegment.position.y + 0.9,
      z: startSegment.position.z,
    },
    finish: {
      x: finishSegment.position.x,
      y: finishSegment.position.y + 0.6,
      z: finishSegment.position.z,
    },
  };
}

export interface FramingSample {
  timeSeconds: number;
  subject: Vec3;
}

/**
 * Samples a sequence in a given aspect and lists frames where the subject is
 * outside the safe area. Used by tests and the editor's framing indicator.
 */
export function framingViolations(
  sequence: Pick<CameraSequenceV1, "shots">,
  context: CameraFrameContext,
  samples: readonly FramingSample[],
  aspect: CameraAspect = "landscape",
  margin = 0.92,
): Array<{ timeSeconds: number; shotId: string; projection: PointProjection }> {
  const violations: Array<{
    timeSeconds: number;
    shotId: string;
    projection: PointProjection;
  }> = [];
  for (const sample of samples) {
    const frame = evaluateCamera(sequence, sample.timeSeconds, context);
    if (!frame) {
      continue;
    }
    const projection = projectPoint(frame, sample.subject, aspect, margin);
    if (!projection.inside) {
      violations.push({ timeSeconds: sample.timeSeconds, shotId: frame.shotId, projection });
    }
  }
  return violations;
}
