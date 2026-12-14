import type { RaceType } from "@marble-studio/shared-types";
import type { TrackEnvironmentKey } from "@marble-studio/shared-types";
import { modeDefaultRules } from "./rules.js";
import type { RaceRules } from "./types.js";

/** Spawn formation understood by the physics sandbox and the track builder. */
export type RaceFormation = "GRID" | "CIRCLE" | "LINE";

/**
 * A reusable race template. Templates are versioned configs, not saved rows:
 * creating a race from one copies these values into `Race.configJson` so the
 * race keeps its own seed, roster and config hash.
 */
export interface RaceTemplate {
  version: 1;
  key: string;
  name: string;
  description: string;
  mode: RaceType;
  /** Roster size the template is tuned for; callers may still pick fewer. */
  participantCount: number;
  rules: RaceRules;
  formation: RaceFormation;
  marble: {
    size: number;
    mass: number;
  };
  environment: TrackEnvironmentKey;
  /** Obstacle keys the builder should pre-place (see obstacle-library). */
  obstacles: readonly string[];
}

function template(
  input: Omit<RaceTemplate, "version" | "rules" | "marble"> & {
    rules?: Partial<RaceRules>;
    marble?: Partial<RaceTemplate["marble"]>;
  },
): RaceTemplate {
  return {
    version: 1,
    key: input.key,
    name: input.name,
    description: input.description,
    mode: input.mode,
    participantCount: input.participantCount,
    rules: { ...modeDefaultRules(input.mode), ...input.rules },
    formation: input.formation,
    marble: { size: 0.22, ...input.marble, mass: input.marble?.mass ?? 1 },
    environment: input.environment,
    obstacles: [...input.obstacles],
  };
}

const RACE_TEMPLATES: readonly RaceTemplate[] = [
  template({
    key: "20-countries-extreme",
    name: "20 Countries Extreme",
    description:
      "Twenty marbles, a lava arena and three rotating hazards. One survivor after the fall.",
    mode: "LAST_STANDING",
    participantCount: 20,
    formation: "GRID",
    marble: { size: 0.22, mass: 1 },
    environment: "lava",
    obstacles: ["rotating-hammer", "spinning-wheel", "moving-wall", "elimination-hole"],
  }),
  template({
    key: "50-countries-survival",
    name: "50 Countries Survival",
    description:
      "Fifty marbles endure a five-minute industrial gauntlet. Falls and holes shrink the field.",
    mode: "SURVIVAL",
    participantCount: 50,
    rules: { maxDurationSec: 300 },
    formation: "CIRCLE",
    marble: { size: 0.2, mass: 1 },
    environment: "industrial",
    obstacles: ["funnel", "narrow-bridge", "moving-platform", "rotating-cylinder"],
  }),
  template({
    key: "100-countries-ultimate",
    name: "100 Countries Ultimate",
    description:
      "The full catalog on a fifteen-minute obstacle course. Built for endurance and long-form video.",
    mode: "LAST_STANDING",
    participantCount: 100,
    rules: { maxDurationSec: 900 },
    formation: "GRID",
    marble: { size: 0.18, mass: 1 },
    environment: "colorful-obstacle-arena",
    obstacles: [
      "spinning-wheel",
      "rotating-arm",
      "swinging-obstacle",
      "bouncing-pad",
      "funnel",
      "elimination-hole",
    ],
  }),
  template({
    key: "last-country-standing",
    name: "Last Country Standing",
    description:
      "A classic elimination race: no finish line, no time pressure beyond the cap. Last marble wins.",
    mode: "LAST_STANDING",
    participantCount: 20,
    rules: { maxDurationSec: 600, finishLineRequired: false },
    formation: "CIRCLE",
    marble: { size: 0.24, mass: 1.2 },
    environment: "stadium",
    obstacles: ["rotating-hammer", "moving-gate"],
  }),
  template({
    key: "impossible-obstacle-challenge",
    name: "Impossible Obstacle Challenge",
    description:
      "Sixteen marbles against every hazard in the library. Few are expected to reach the finish line.",
    mode: "FINISH_LINE",
    participantCount: 16,
    rules: { maxDurationSec: 900, finishLineRequired: true },
    formation: "LINE",
    marble: { size: 0.2, mass: 0.9 },
    environment: "lava",
    obstacles: [
      "rotating-hammer",
      "spinning-wheel",
      "rotating-cylinder",
      "moving-wall",
      "falling-platform",
      "narrow-bridge",
      "elimination-hole",
    ],
  }),
  template({
    key: "world-championship",
    name: "World Championship",
    description:
      "Thirty-two countries over two tournament rounds: four heats of eight, then a four-marble final. Bracket seeding is deterministic.",
    mode: "TOURNAMENT",
    participantCount: 32,
    rules: { maxDurationSec: 180 },
    formation: "GRID",
    marble: { size: 0.22, mass: 1 },
    environment: "stadium",
    obstacles: ["moving-gate", "rotating-arm", "bouncing-pad"],
  }),
];

export function listRaceTemplates(): readonly RaceTemplate[] {
  return RACE_TEMPLATES.map((entry) => cloneTemplate(entry));
}

export function getRaceTemplate(key: string): RaceTemplate | null {
  const found = RACE_TEMPLATES.find((entry) => entry.key === key);
  return found ? cloneTemplate(found) : null;
}

/** The config document copied into a race created from this template. */
export function raceTemplateConfig(source: RaceTemplate): Record<string, unknown> {
  const template = cloneTemplate(source);
  return {
    version: 1,
    templateKey: template.key,
    raceType: template.mode,
    rules: { ...template.rules },
    formation: template.formation,
    marble: { ...template.marble },
    environment: template.environment,
    obstacles: [...template.obstacles],
  };
}

function cloneTemplate(source: RaceTemplate): RaceTemplate {
  return {
    ...source,
    rules: { ...source.rules },
    marble: { ...source.marble },
    obstacles: [...source.obstacles],
  };
}
