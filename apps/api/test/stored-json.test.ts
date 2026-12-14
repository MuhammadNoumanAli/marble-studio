import { InternalServerErrorException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { parseStoredIdArray, parseStoredJson } from "../src/modules/simulation/stored-json.js";

describe("stored JSON parsing", () => {
  it("parses stored objects and string arrays", () => {
    expect(parseStoredJson<{ winner: string }>('{"winner":"p1"}', "result for run r1")).toEqual({
      winner: "p1",
    });
    expect(parseStoredIdArray('["p1","p2"]', "participant list for heat 1.0")).toEqual([
      "p1",
      "p2",
    ]);
  });

  it("reports corrupt rows with the stored location and a recovery action", () => {
    expect(() => parseStoredJson("{not-json", "result for run run-123")).toThrow(
      InternalServerErrorException,
    );
    try {
      parseStoredJson("{not-json", "result for run run-123");
      throw new Error("expected parseStoredJson to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect((error as InternalServerErrorException).message).toBe(
        "Stored result for run run-123 is corrupted; re-simulate the race",
      );
    }
  });

  it("rejects arrays that are not participant id lists", () => {
    expect(() => parseStoredIdArray('{"p1":true}', "advancement list for heat 2.1")).toThrow(
      /not a participant id array/,
    );
    expect(() => parseStoredIdArray("[1,2]", "participant list for heat 1.0")).toThrow(
      /not a participant id array/,
    );
    expect(() => parseStoredIdArray("[]", "participant list for heat 1.0")).not.toThrow();
  });
});
