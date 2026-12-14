import { describe, expect, it } from "vitest";
import { MAX_RACE_PARTICIPANTS } from "@marble-studio/shared-types";
import { getRaceTemplate, listRaceTemplates, raceTemplateConfig } from "./templates.js";
import { modeDefaultRules } from "./rules.js";
import { planTournamentHeats } from "./series.js";

const REQUIRED_KEYS = [
  "20-countries-extreme",
  "50-countries-survival",
  "100-countries-ultimate",
  "last-country-standing",
  "impossible-obstacle-challenge",
  "world-championship",
] as const;

describe("race templates", () => {
  it("ships the six brief templates with unique keys", () => {
    const templates = listRaceTemplates();
    expect(templates).toHaveLength(6);
    expect(new Set(templates.map((entry) => entry.key)).size).toBe(6);
    for (const key of REQUIRED_KEYS) {
      expect(getRaceTemplate(key)?.name).toBeTruthy();
    }
  });

  it("keeps every roster inside the shared participant limits", () => {
    for (const template of listRaceTemplates()) {
      expect(template.participantCount).toBeGreaterThanOrEqual(2);
      expect(template.participantCount).toBeLessThanOrEqual(MAX_RACE_PARTICIPANTS);
      expect(template.marble.size).toBeGreaterThanOrEqual(0.12);
      expect(template.marble.size).toBeLessThanOrEqual(0.4);
      expect(template.marble.mass).toBeGreaterThanOrEqual(0.1);
      expect(template.marble.mass).toBeLessThanOrEqual(5);
    }
  });

  it("derives rules from the mode defaults and only overrides validated fields", () => {
    for (const template of listRaceTemplates()) {
      const defaults = modeDefaultRules(template.mode);
      expect(template.rules.mode).toBe(template.mode);
      expect(template.rules.eliminationMode).toBe(defaults.eliminationMode);
      expect(template.rules.maxDurationSec).toBeLessThanOrEqual(900);
      expect(template.rules.maxDurationSec).toBeGreaterThanOrEqual(5);
    }
  });

  it("describes the two-round world championship bracket it actually produces", () => {
    const championship = getRaceTemplate("world-championship");
    expect(championship?.mode).toBe("TOURNAMENT");
    expect(championship?.participantCount).toBe(32);
    // 32 participants at the default heat size of 8 play four heats, then one
    // four-marble final: two rounds, not three.
    expect(
      planTournamentHeats(
        Array.from({ length: 32 }, (_, index) => index),
        1,
      ),
    ).toHaveLength(4);
    expect(championship?.description).toContain("two tournament rounds");
    expect(championship?.description).not.toContain("three tournament rounds");
  });

  it("returns copies so callers cannot mutate the catalog", () => {
    const first = getRaceTemplate("20-countries-extreme");
    expect(first).not.toBeNull();
    first!.rules.fallBelowY = 99;
    first!.obstacles.push("mutated");
    const second = getRaceTemplate("20-countries-extreme");
    expect(second?.rules.fallBelowY).toBe(-5);
    expect(second?.obstacles).not.toContain("mutated");
  });

  it("returns null for an unknown key", () => {
    expect(getRaceTemplate("not-a-template")).toBeNull();
  });

  it("copies the template into a versioned config document", () => {
    const template = getRaceTemplate("impossible-obstacle-challenge")!;
    const config = raceTemplateConfig(template);
    expect(config).toMatchObject({
      version: 1,
      templateKey: "impossible-obstacle-challenge",
      raceType: "FINISH_LINE",
      environment: "lava",
      formation: "LINE",
    });
    expect(config.rules).toEqual(template.rules);
    expect(config.obstacles).toEqual(template.obstacles);
  });
});
