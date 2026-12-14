import { describe, expect, it } from "vitest";
import { canonicalize } from "../json.js";
import { CameraSequenceSaveSchema, CameraSequenceV1Schema } from "./camera.js";

function pose(anchor: "field" | "marble" = "field", marbleSeedIndex: number | null = null) {
  return {
    anchor,
    marbleSeedIndex,
    yawDeg: -20,
    pitchDeg: 24,
    distance: 30,
    fov: 44,
  };
}

function sequence(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    shots: [
      {
        id: "shot-1",
        name: "Establish",
        rig: "stadium",
        durationSec: 5,
        from: pose(),
        to: pose(),
      },
    ],
    ...overrides,
  };
}

describe("camera sequence schema", () => {
  it("fills the documented defaults and round-trips canonical JSON", () => {
    const parsed = CameraSequenceV1Schema.parse(sequence());
    expect(parsed.aspect).toBe("landscape");
    expect(parsed.overlays).toEqual({ title: true, leaderboard: true, eliminations: true });
    expect(parsed.shots[0]!.easing).toBe("ease-in-out");
    expect(parsed.shots[0]!.transition).toBe("cut");
    expect(parsed.shots[0]!.transitionSec).toBe(0.6);
    expect(parsed.shots[0]!.from.zoom).toBe(1);
    expect(parsed.shots[0]!.from.targetOffset).toEqual({ x: 0, y: 0, z: 0 });

    const serialized = canonicalize(parsed);
    expect(CameraSequenceV1Schema.parse(JSON.parse(serialized))).toEqual(parsed);
    expect(CameraSequenceSaveSchema.parse({ config: parsed }).config).toEqual(parsed);
  });

  it("requires a marble seed for marble-anchored poses", () => {
    const invalid = sequence();
    invalid.shots[0]!.from = pose("marble", null);
    const result = CameraSequenceV1Schema.safeParse(invalid);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["shots", 0, "from", "marbleSeedIndex"]);
    expect(CameraSequenceV1Schema.safeParse(sequence()).success).toBe(true);
  });

  it("rejects empty sequences and duplicate shot ids", () => {
    expect(CameraSequenceV1Schema.safeParse(sequence({ shots: [] })).success).toBe(false);
    const duplicate = sequence();
    duplicate.shots.push({ ...duplicate.shots[0]! });
    const result = CameraSequenceV1Schema.safeParse(duplicate);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain("Duplicate shot id");
  });

  it("rejects unknown shot and pose keys", () => {
    expect(
      CameraSequenceV1Schema.safeParse(sequence({ shots: [{ ...sequence().shots[0], extra: 1 }] }))
        .success,
    ).toBe(false);
    const invalidPose = sequence();
    invalidPose.shots[0]!.from = { ...pose(), rollDeg: 4 };
    expect(CameraSequenceV1Schema.safeParse(invalidPose).success).toBe(false);
  });

  it("limits the timeline to 40 shots and requires positive durations", () => {
    const tooMany = sequence({
      shots: Array.from({ length: 41 }, (_, index) => ({
        ...sequence().shots[0]!,
        id: `shot-${index + 1}`,
      })),
    });
    expect(CameraSequenceV1Schema.safeParse(tooMany).success).toBe(false);
    const zero = sequence();
    zero.shots[0]!.durationSec = 0;
    expect(CameraSequenceV1Schema.safeParse(zero).success).toBe(false);
  });
});
