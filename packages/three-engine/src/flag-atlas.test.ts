import { COUNTRIES, findCountry } from "@marble-studio/shared-types";
import { describe, expect, it } from "vitest";
import {
  FLAG_ATLAS,
  FLAG_BAND_MAX_U,
  computeFlagBand,
  fitContain,
  flagContentBox,
  planFlagSlot,
  slotCell,
} from "./flag-atlas.js";

describe("flag atlas layout", () => {
  it("uses the documented 8×8 grid and atlas size", () => {
    expect(FLAG_ATLAS.slots).toBe(64);
    expect(FLAG_ATLAS.width).toBe(2048);
    expect(FLAG_ATLAS.height).toBe(1152);
  });

  it("places slots left-to-right, top-to-bottom", () => {
    expect(slotCell(0)).toEqual({ x: 0, y: 0, width: 256, height: 144 });
    expect(slotCell(7)).toEqual({ x: 1792, y: 0, width: 256, height: 144 });
    expect(slotCell(8)).toEqual({ x: 0, y: 144, width: 256, height: 144 });
    expect(slotCell(63)).toEqual({ x: 1792, y: 1008, width: 256, height: 144 });
    expect(() => slotCell(64)).toThrow(RangeError);
    expect(() => slotCell(-1)).toThrow(RangeError);
  });

  it("fits a 16:9 image inside a cell with the two-pixel gutter", () => {
    const cell = slotCell(0);
    const area = {
      x: cell.x + FLAG_ATLAS.gutter,
      y: cell.y + FLAG_ATLAS.gutter,
      width: cell.width - FLAG_ATLAS.gutter * 2,
      height: cell.height - FLAG_ATLAS.gutter * 2,
    };
    const fitted = fitContain(512, 288, area);
    expect(fitted.width).toBeLessThanOrEqual(252);
    expect(fitted.height).toBeLessThanOrEqual(140);
    expect(fitted.x).toBeGreaterThanOrEqual(2);
    expect(fitted.y).toBeGreaterThanOrEqual(2);
    expect(fitted.x + fitted.width).toBeLessThanOrEqual(254);
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(142);
  });

  it("recovers the artwork box inside the padded 512×288 texture", () => {
    expect(flagContentBox(512, 288, 1.5)).toMatchObject({ width: 432, height: 288 });
    expect(flagContentBox(512, 288, 1)).toMatchObject({ width: 288, height: 288 });
    const qatar = flagContentBox(512, 288, 2.545);
    expect(qatar.width).toBe(512);
    expect(qatar.height).toBeLessThan(210);
    expect(qatar.height).toBeGreaterThan(195);
  });

  it("preserves the physical flag aspect on the sphere band", () => {
    for (const aspect of [1, 1.5, 2.545]) {
      const band = computeFlagBand(aspect);
      expect((2 * band.uSpan) / band.vSpan).toBeCloseTo(aspect, 5);
      expect(band.uSpan).toBeLessThanOrEqual(FLAG_BAND_MAX_U);
    }
  });

  it("caps wide flags at the seam without exceeding the band", () => {
    const band = computeFlagBand(8);
    expect(band.uSpan).toBe(FLAG_BAND_MAX_U);
    expect(band.vSpan).toBeCloseTo((2 * FLAG_BAND_MAX_U) / 8, 5);
  });

  it("plans a slot whose UV rect matches the native aspect", () => {
    const japan = findCountry("JP");
    expect(japan).toBeDefined();
    if (!japan) return;

    const { assignment, destination } = planFlagSlot(
      {
        code: japan.code,
        aspect: japan.aspect,
        secondaryColor: "#101820",
        imageWidth: 512,
        imageHeight: 288,
      },
      0,
      0,
    );

    expect(destination.width).toBeGreaterThan(240);
    expect(assignment.aspectScale).toBeCloseTo((japan.aspect * 0.44) / 2, 5);
    const [u0, v0, u1, v1] = assignment.uvRect;
    expect(u0).toBeGreaterThanOrEqual(0);
    expect(v0).toBeGreaterThanOrEqual(0);
    expect(u1).toBeLessThanOrEqual(1);
    expect(v1).toBeLessThanOrEqual(1);
    expect(u1).toBeGreaterThan(u0);
    expect(v1).toBeGreaterThan(v0);

    const pixelWidth = (u1 - u0) * FLAG_ATLAS.width;
    const pixelHeight = (v1 - v0) * FLAG_ATLAS.height;
    expect(pixelWidth / pixelHeight).toBeCloseTo(japan.aspect, 1);
  });

  it("keeps every catalog flag inside a single cell", () => {
    COUNTRIES.forEach((country, index) => {
      const slot = index % FLAG_ATLAS.slots;
      const atlasIndex = Math.floor(index / FLAG_ATLAS.slots);
      const { assignment } = planFlagSlot(
        {
          code: country.code,
          aspect: country.aspect,
          secondaryColor: "#000000",
          imageWidth: 512,
          imageHeight: 288,
        },
        atlasIndex,
        slot,
      );
      const [u0, v0, u1, v1] = assignment.uvRect;
      expect(u0).toBeGreaterThanOrEqual(0);
      expect(v0).toBeGreaterThanOrEqual(0);
      expect(u1).toBeLessThanOrEqual(1);
      expect(v1).toBeLessThanOrEqual(1);
      expect(assignment.atlasIndex).toBe(atlasIndex);
    });
  });
});
