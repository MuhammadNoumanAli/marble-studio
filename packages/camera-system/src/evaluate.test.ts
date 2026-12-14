import {
  CAMERA_ASPECT_PRESETS,
  CameraSequenceV1Schema,
  createTrackSegment,
  type CameraPose,
  type CameraRig,
  type TrackConfigV1,
} from "@marble-studio/shared-types";
import { describe, expect, it } from "vitest";
import {
  CAMERA_RIG_PRESETS,
  createCameraShot,
  createDefaultCameraSequence,
  easeCamera,
  evaluateCamera,
  findShot,
  interpolatePose,
  nextShotId,
  projectPoint,
  resolveAnchorTarget,
  rigPreset,
  sequenceDuration,
  shotStartTimes,
  trackCameraAnchors,
  type CameraFrameContext,
} from "./index.js";

const context: CameraFrameContext = {
  field: { x: 0, y: 1, z: 0 },
  start: { x: -6, y: 0.5, z: 4 },
  finish: { x: 0, y: 0.4, z: -8 },
  marbles: [
    { x: 2, y: 0.2, z: 1 },
    { x: -2, y: 0.2, z: -1 },
  ],
  leaderSeedIndex: 0,
};

function frameAt(timeSeconds: number, sequence = createDefaultCameraSequence("vertical")) {
  const frame = evaluateCamera(sequence, timeSeconds, context);
  expect(frame).not.toBeNull();
  return frame!;
}

describe("camera timeline", () => {
  it("sums shot durations and clamps lookups to the sequence", () => {
    const sequence = createDefaultCameraSequence();
    expect(sequenceDuration(sequence)).toBe(29);
    expect(shotStartTimes(sequence)).toEqual([0, 5, 9, 15, 19, 24]);
    expect(findShot(sequence, -4)).toMatchObject({ index: 0, localSeconds: 0 });
    expect(findShot(sequence, 4.999)).toMatchObject({ index: 0, localSeconds: 4.999 });
    expect(findShot(sequence, 5)).toMatchObject({ index: 1, localSeconds: 0 });
    expect(findShot(sequence, 29)).toMatchObject({ index: 5, localSeconds: 5 });
    expect(findShot(sequence, 90)).toMatchObject({ index: 5, localSeconds: 5 });
  });

  it("maps easing curves from 0 to 1 and keeps them monotonic", () => {
    for (const easing of ["linear", "ease-in", "ease-out", "ease-in-out", "smoothstep"] as const) {
      expect(easeCamera(easing, -1)).toBe(0);
      expect(easeCamera(easing, 0)).toBe(0);
      expect(easeCamera(easing, 1)).toBe(1);
      expect(easeCamera(easing, 2)).toBe(1);
      let previous = 0;
      for (let step = 1; step <= 20; step += 1) {
        const value = easeCamera(easing, step / 20);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
  });

  it("is deterministic for the same sequence, time and context", () => {
    const sequence = createDefaultCameraSequence();
    const first = evaluateCamera(sequence, 10.25, context);
    const second = evaluateCamera(sequence, 10.25, context);
    expect(second).toEqual(first);
    expect(evaluateCamera(sequence, 3, context)).not.toEqual(first);
  });

  it("switches anchors at the midpoint of a pose interpolation", () => {
    const from: CameraPose = {
      anchor: "field",
      marbleSeedIndex: null,
      yawDeg: 0,
      pitchDeg: 20,
      distance: 20,
      zoom: 1,
      fov: 44,
      targetOffset: { x: 0, y: 0, z: 0 },
    };
    const to: CameraPose = {
      ...from,
      anchor: "marble",
      marbleSeedIndex: 1,
      targetOffset: { x: 1, y: 0, z: 0 },
    };
    expect(interpolatePose(from, to, 0.49).anchor).toBe("field");
    expect(interpolatePose(from, to, 0.5).anchor).toBe("marble");
    expect(interpolatePose(from, to, 1).targetOffset).toEqual({ x: 1, y: 0, z: 0 });
  });

  it("resolves leader, marble, start and finish anchors with a field fallback", () => {
    const pose = (anchor: CameraPose["anchor"], seed: number | null): CameraPose => ({
      anchor,
      marbleSeedIndex: seed,
      yawDeg: 0,
      pitchDeg: 20,
      distance: 20,
      zoom: 1,
      fov: 44,
      targetOffset: { x: 0.5, y: 0.5, z: 0.5 },
    });
    expect(resolveAnchorTarget(pose("field", null), context)).toEqual({ x: 0.5, y: 1.5, z: 0.5 });
    expect(resolveAnchorTarget(pose("start", null), context)).toEqual({
      x: -5.5,
      y: 1,
      z: 4.5,
    });
    expect(resolveAnchorTarget(pose("finish", null), context)).toEqual({
      x: 0.5,
      y: 0.9,
      z: -7.5,
    });
    expect(resolveAnchorTarget(pose("leader", null), context)).toEqual({
      x: 2.5,
      y: 0.7,
      z: 1.5,
    });
    expect(resolveAnchorTarget(pose("marble", 1), context)).toEqual({
      x: -1.5,
      y: 0.7,
      z: -0.5,
    });
    const emptyLeader = { ...context, leaderSeedIndex: null, marbles: [null, null] };
    expect(resolveAnchorTarget(pose("leader", null), emptyLeader)).toEqual({
      x: 0.5,
      y: 1.5,
      z: 0.5,
    });
    expect(resolveAnchorTarget(pose("marble", 1), emptyLeader)).toEqual({
      x: 0.5,
      y: 1.5,
      z: 0.5,
    });
  });

  it("blends smoothly into a shot and returns to the normal pose afterwards", () => {
    const sequence = createDefaultCameraSequence();
    const beforeBoundary = frameAt(4.9999, sequence);
    const boundary = frameAt(5, sequence);
    expect(boundary.inTransition).toBe(true);
    expect(boundary.position.x).toBeCloseTo(beforeBoundary.position.x, 3);
    expect(boundary.position.y).toBeCloseTo(beforeBoundary.position.y, 3);
    expect(boundary.position.z).toBeCloseTo(beforeBoundary.position.z, 3);
    expect(boundary.shotIndex).toBe(1);
    const afterTransition = frameAt(5.9, sequence);
    expect(afterTransition.inTransition).toBe(false);
    expect(afterTransition.position.x).not.toBeCloseTo(boundary.position.x, 3);
  });

  it("uses the free rig with the same orbit evaluation as every other rig", () => {
    for (const rig of Object.keys(CAMERA_RIG_PRESETS) as CameraRig[]) {
      const sequence = {
        version: 1 as const,
        aspect: "landscape" as const,
        overlays: { title: true, leaderboard: true, eliminations: true },
        shots: [createCameraShot(rig, `shot-${rig}`, rig)],
      };
      expect(CameraSequenceV1Schema.safeParse(sequence).success).toBe(true);
      const frame = evaluateCamera(sequence, 2, context);
      expect(frame).not.toBeNull();
      for (const value of [
        frame!.position.x,
        frame!.position.y,
        frame!.position.z,
        frame!.target.x,
        frame!.target.y,
        frame!.target.z,
        frame!.fov,
      ]) {
        expect(Number.isFinite(value)).toBe(true);
      }
    }
  });

  it("keeps the leader inside a vertical frame across every default shot", () => {
    const sequence = createDefaultCameraSequence("vertical");
    const violations: string[] = [];
    for (const [index, shot] of sequence.shots.entries()) {
      const start = shotStartTimes(sequence)[index]!;
      for (const fraction of [0.2, 0.45, 0.7, 0.95]) {
        const time = start + shot.durationSec * fraction;
        const frame = frameAt(time, sequence);
        const subject =
          shot.rig === "finish-line"
            ? context.finish
            : shot.rig === "marble-tracking"
              ? context.marbles[0]!
              : context.marbles[context.leaderSeedIndex ?? 0]!;
        const projection = projectPoint(frame, subject, "vertical", 0.92);
        if (!projection.inside) {
          violations.push(
            `${shot.id}@${time.toFixed(2)}s x=${projection.x.toFixed(2)} y=${projection.y.toFixed(2)}`,
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("projects points into the frame and rejects points behind the camera", () => {
    const frame = {
      position: { x: 0, y: 2, z: 10 },
      target: { x: 0, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      fov: 50,
    };
    const centre = projectPoint(frame, { x: 0, y: 0, z: 0 });
    expect(centre.inside).toBe(true);
    expect(centre.x).toBeCloseTo(0, 5);
    expect(centre.y).toBeCloseTo(0, 5);
    const farRight = projectPoint(frame, { x: 16, y: 0, z: 0 });
    expect(farRight.inside).toBe(false);
    const behind = projectPoint(frame, { x: 0, y: 0, z: 20 });
    expect(behind.inside).toBe(false);
    expect(CAMERA_ASPECT_PRESETS.vertical.aspect).toBeCloseTo(9 / 16, 6);
    expect(projectPoint(frame, { x: 0, y: 0, z: 0 }, "vertical").inside).toBe(true);
  });

  it("derives anchors from the saved track segments", () => {
    const start = createTrackSegment("start-gate", "start", { x: -5, y: 0, z: 5 });
    const finish = createTrackSegment("finish-line", "finish", { x: 0, y: 0, z: -9 });
    const straight = createTrackSegment("straight", "straight", { x: 5, y: 1, z: 0 });
    const track = {
      version: 1,
      environment: "stadium",
      segments: [start, finish, straight],
      obstacles: [],
      models: [],
    } satisfies TrackConfigV1;
    const anchors = trackCameraAnchors(track);
    expect(anchors.start).toEqual({ x: -5, y: 0.9, z: 5 });
    expect(anchors.finish).toEqual({ x: 0, y: 0.6, z: -9 });
    expect(anchors.field.x).toBeCloseTo(0, 6);
    expect(anchors.field.y).toBeCloseTo(1 / 3 + 1.4, 6);
    expect(anchors.field.z).toBeCloseTo(-4 / 3, 6);
    expect(trackCameraAnchors({ segments: [] }).field).toEqual({ x: 0, y: 1, z: 0 });
  });

  it("creates unique shot ids and independent rig poses", () => {
    const sequence = createDefaultCameraSequence();
    expect(nextShotId(sequence)).toBe("shot-7");
    expect(nextShotId({ shots: [{ ...sequence.shots[0]!, id: "shot-7" }] })).toBe("shot-2");
    const first = rigPreset("marble-tracking", 3);
    const second = rigPreset("marble-tracking", 3);
    expect(second).toEqual(first);
    second.targetOffset.x = 9;
    expect(first.targetOffset.x).toBe(0);
  });
});
