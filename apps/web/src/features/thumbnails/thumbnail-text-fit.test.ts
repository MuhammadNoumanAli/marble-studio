import { describe, expect, it } from "vitest";
import { fitWrappedTextBlock } from "./thumbnail-text-fit";

describe("fitWrappedTextBlock", () => {
  it("keeps the configured size and single wrap call when text already fits", () => {
    let calls = 0;
    const result = fitWrappedTextBlock({
      fontSize: 40,
      lineHeight: 0.9,
      maxHeight: 300,
      wrap: (size) => {
        calls += 1;
        expect(size).toBe(40);
        return ["A", "B"];
      },
    });
    expect(result).toEqual({ fontSize: 40, lines: ["A", "B"] });
    expect(calls).toBe(1);
  });

  it("accepts text that exactly fills the layer height", () => {
    const result = fitWrappedTextBlock({
      fontSize: 20,
      lineHeight: 1,
      maxHeight: 100,
      wrap: () => ["1", "2", "3", "4", "5"],
    });
    expect(result.fontSize).toBe(20);
    expect(result.lines).toHaveLength(5);
  });

  it("shrinks the font size until wrapped lines fit the height", () => {
    const wrap = (size: number) =>
      size >= 120 ? ["PHASE 9", "AUDIT", "VISUAL"] : ["PHASE 9", "AUDIT VISUAL"];
    const result = fitWrappedTextBlock({
      fontSize: 172,
      lineHeight: 0.9,
      maxHeight: 300,
      wrap,
    });
    // 3 lines fit at 111 (3 * 111 * 0.9 = 299.7); two lines fit at 119 or lower.
    expect(result.fontSize).toBe(119);
    expect(result.lines).toEqual(["PHASE 9", "AUDIT VISUAL"]);
    expect(result.lines.length * result.fontSize * 0.9).toBeLessThanOrEqual(300);
  });

  it("re-wraps at each candidate size instead of keeping stale lines", () => {
    const result = fitWrappedTextBlock({
      fontSize: 120,
      lineHeight: 1,
      maxHeight: 200,
      wrap: (size) => (size >= 100 ? ["a", "b", "c", "d"] : ["a", "b"]),
    });
    expect(result).toEqual({ fontSize: 99, lines: ["a", "b"] });
  });

  it("stops at the minimum font size when the text still cannot fit", () => {
    const result = fitWrappedTextBlock({
      fontSize: 172,
      lineHeight: 1,
      maxHeight: 10,
      minFontSize: 8,
      wrap: () => ["line 1", "line 2"],
    });
    expect(result.fontSize).toBe(8);
    expect(result.lines).toEqual(["line 1", "line 2"]);
  });

  it("never grows past the configured size when minFontSize is larger", () => {
    const result = fitWrappedTextBlock({
      fontSize: 12,
      lineHeight: 1,
      maxHeight: 10,
      minFontSize: 30,
      wrap: () => ["a", "b"],
    });
    expect(result.fontSize).toBe(12);
  });
});
