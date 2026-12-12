import { describe, expect, it } from "vitest";
import {
  COUNTRIES,
  COUNTRY_REGION_ORDER,
  CountryRegion,
  defaultMarbleColors,
  findCountry,
  getCountry,
  isCountryCode,
  listCountries,
  normalizeCountryText,
  searchCountries,
} from "./countries.js";

describe("country catalog", () => {
  it("contains a unique, uppercase ISO alpha-2 entry per country", () => {
    expect(COUNTRIES.length).toBeGreaterThanOrEqual(190);
    const codes = new Set<string>();
    for (const country of COUNTRIES) {
      expect(country.code).toMatch(/^[A-Z]{2}$/);
      expect(codes.has(country.code)).toBe(false);
      codes.add(country.code);
      expect(country.name.length).toBeGreaterThan(0);
      expect(country.flag).toBe(`/flags/${country.code.toLowerCase()}.png`);
      expect(country.aspect).toBeGreaterThan(0.3);
      expect(country.aspect).toBeLessThan(5);
      expect(COUNTRY_REGION_ORDER).toContain(country.region);
    }
  });

  it("is sorted by name", () => {
    for (let index = 1; index < COUNTRIES.length; index += 1) {
      const previous = COUNTRIES[index - 1];
      const current = COUNTRIES[index];
      expect(previous && current).toBeTruthy();
      if (!previous || !current) continue;
      expect(previous.name.localeCompare(current.name, "en")).toBeLessThanOrEqual(0);
    }
  });

  it("finds known and unknown codes", () => {
    expect(isCountryCode("JP")).toBe(true);
    expect(isCountryCode("jp")).toBe(false);
    expect(isCountryCode("XX")).toBe(false);
    expect(findCountry("jp")?.name).toBe("Japan");
    expect(findCountry("CH")?.aspect).toBe(1);
    expect(findCountry("JP")?.aspect).toBeCloseTo(1.5, 3);
    expect(findCountry("QA")?.aspect).toBeCloseTo(2.545, 3);
    expect(findCountry(undefined)).toBeUndefined();
    expect(() => getCountry("ZZ")).toThrow(/Unknown country/);
  });

  it("searches names, aliases and codes case- and accent-insensitively", () => {
    expect(normalizeCountryText("Türkiye")).toBe("turkiye");
    expect(searchCountries("usa").map((country) => country.code)).toContain("US");
    expect(searchCountries("britain").map((country) => country.code)).toContain("GB");
    expect(searchCountries("cote").map((country) => country.code)).toContain("CI");
    expect(searchCountries("south korea").map((country) => country.code)).toEqual(["KR"]);
    expect(searchCountries("united").map((country) => country.code)).toEqual(
      expect.arrayContaining(["US", "GB", "AE"]),
    );
    expect(searchCountries("")).toHaveLength(COUNTRIES.length);
  });

  it("filters by region", () => {
    const asia = listCountries(CountryRegion.ASIA);
    expect(asia.length).toBeGreaterThan(20);
    expect(asia.every((country) => country.region === CountryRegion.ASIA)).toBe(true);
    expect(searchCountries("", CountryRegion.OCEANIA).every((c) => c.region === "OCEANIA")).toBe(
      true,
    );
  });

  it("produces deterministic, contrasting default colors", () => {
    const first = defaultMarbleColors("JP");
    const second = defaultMarbleColors("JP");
    expect(first).toEqual(second);
    expect(first.primary).toMatch(/^#[0-9a-f]{6}$/);
    expect(first.secondary).toMatch(/^#[0-9a-f]{6}$/);
    expect(first.primary).not.toBe(first.secondary);
  });
});
