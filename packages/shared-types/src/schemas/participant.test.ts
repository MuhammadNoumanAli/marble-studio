import { describe, expect, it } from "vitest";
import {
  MAX_RACE_PARTICIPANTS,
  RaceParticipantListSchema,
  type RaceParticipantInput,
} from "./participant.js";

const COLORS = { colorPrimary: "#ABCDEF", colorSecondary: "#123456" };

function participant(countryCode: string): RaceParticipantInput {
  return {
    countryCode,
    colorPrimary: COLORS.colorPrimary,
    colorSecondary: COLORS.colorSecondary,
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass",
  };
}

describe("participant validation", () => {
  it("accepts 20 countries, lowercases colors and fills defaults", () => {
    const codes = [
      "JP",
      "US",
      "GB",
      "BR",
      "DE",
      "FR",
      "IT",
      "ES",
      "CA",
      "AU",
      "CN",
      "IN",
      "MX",
      "ZA",
      "KE",
      "NG",
      "AR",
      "CL",
      "SE",
      "NO",
    ];
    const result = RaceParticipantListSchema.safeParse(codes.map(participant));
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toHaveLength(20);
    expect(result.data[0]?.colorPrimary).toBe("#abcdef");
    expect(result.data[0]?.material).toBe("glass");
    expect(result.data[0]?.marbleSize).toBe(0.2);
  });

  it("rejects duplicate countries", () => {
    const result = RaceParticipantListSchema.safeParse([participant("JP"), participant("JP")]);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues[0]?.message).toMatch(/already selected/);
  });

  it("rejects countries outside the catalog", () => {
    const result = RaceParticipantListSchema.safeParse([participant("JP"), participant("ZZ")]);
    expect(result.success).toBe(false);
  });

  it("rejects more than the hard cap instead of truncating", () => {
    const codes = [
      "JP",
      "US",
      "GB",
      "BR",
      "DE",
      "FR",
      "IT",
      "ES",
      "CA",
      "AU",
      "CN",
      "IN",
      "MX",
      "ZA",
      "KE",
      "NG",
      "AR",
      "CL",
      "SE",
      "NO",
      "FI",
      "DK",
      "PL",
      "PT",
      "GR",
      "TR",
      "EG",
      "MA",
      "GH",
      "ET",
      "SA",
      "AE",
      "IL",
      "IR",
      "PK",
      "BD",
      "LK",
      "NP",
      "TH",
      "VN",
      "MY",
      "SG",
      "ID",
      "PH",
      "KR",
      "NZ",
      "FJ",
      "PE",
      "CO",
      "VE",
      "EC",
      "BO",
      "PY",
      "UY",
      "CR",
      "PA",
      "GT",
      "CU",
      "JM",
      "TT",
      "IE",
      "IS",
      "AT",
      "CH",
      "BE",
      "NL",
      "LU",
      "CZ",
      "SK",
      "HU",
      "RO",
      "BG",
      "HR",
      "SI",
      "RS",
      "UA",
      "BY",
      "LT",
      "LV",
      "EE",
      "MT",
      "CY",
      "GE",
      "AM",
      "AZ",
      "KZ",
      "UZ",
      "TM",
      "KG",
      "TJ",
      "MN",
      "MM",
      "KH",
      "LA",
      "BN",
      "TL",
      "MV",
      "BT",
      "AF",
      "IQ",
      "SY",
      "JO",
      "LB",
      "KW",
      "QA",
      "BH",
      "OM",
      "YE",
      "SD",
      "TN",
    ];
    expect(codes.length).toBeGreaterThan(MAX_RACE_PARTICIPANTS);
    const result = RaceParticipantListSchema.safeParse(codes.map(participant));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.code === "too_big")).toBe(true);
  });

  it("rejects a single participant and invalid colors", () => {
    expect(RaceParticipantListSchema.safeParse([participant("JP")]).success).toBe(false);
    const badColor = RaceParticipantListSchema.safeParse([
      { ...participant("JP"), colorPrimary: "red" },
      participant("US"),
    ]);
    expect(badColor.success).toBe(false);
  });
});
