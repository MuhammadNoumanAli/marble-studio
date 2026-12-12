import { z } from "zod";
import { isCountryCode } from "../countries.js";
import { CountryCodeSchema } from "./common.js";

/** A race needs at least two marbles to be meaningful. */
export const MIN_RACE_PARTICIPANTS = 2;

/**
 * Hard cap shared by the API, the designer UI and the atlas planning math.
 * Requests above it are rejected with a field-level error; they are never
 * silently truncated.
 */
export const MAX_RACE_PARTICIPANTS = 100;

/** 8×8 atlas grid from docs/08-performance.md §8.3.1. */
export const MAX_COUNTRIES_PER_ATLAS = 64;

export const MarbleMaterial = {
  GLASS: "glass",
  GLOSSY: "glossy",
  MATTE: "matte",
} as const;
export type MarbleMaterial = (typeof MarbleMaterial)[keyof typeof MarbleMaterial];

export const MarbleMaterialSchema = z.enum(["glass", "glossy", "matte"]);

export const HexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a six-digit hex value like #1a2b3c")
  .transform((value) => value.toLowerCase());

export const CountrySelectionSchema = CountryCodeSchema.refine(isCountryCode, {
  message: "Country is not in the catalog",
});

/**
 * One participant exactly as the designer submits it. `seedIndex`, `displayName`
 * defaults and row IDs are assigned by the API so the order of this array is
 * the deterministic spawn order.
 */
export const RaceParticipantInputSchema = z
  .object({
    countryCode: CountrySelectionSchema,
    displayName: z.string().trim().min(1).max(80).optional(),
    colorPrimary: HexColorSchema,
    colorSecondary: HexColorSchema,
    marbleSize: z.number().min(0.12).max(0.4).default(0.2),
    marbleMass: z.number().min(0.1).max(5).default(1),
    material: MarbleMaterialSchema.default(MarbleMaterial.GLASS),
  })
  .strict();

export const RaceParticipantListSchema = z
  .array(RaceParticipantInputSchema)
  .min(MIN_RACE_PARTICIPANTS, `Select at least ${MIN_RACE_PARTICIPANTS} countries`)
  .max(
    MAX_RACE_PARTICIPANTS,
    `At most ${MAX_RACE_PARTICIPANTS} countries can race; remove the extra entries`,
  )
  .superRefine((participants, context) => {
    const seen = new Set<string>();
    participants.forEach((participant, index) => {
      if (seen.has(participant.countryCode)) {
        context.addIssue({
          code: "custom",
          path: [index, "countryCode"],
          message: `Country ${participant.countryCode} is already selected`,
        });
      }
      seen.add(participant.countryCode);
    });
  });

export const RaceParticipantsReplaceSchema = z
  .object({
    participants: RaceParticipantListSchema,
  })
  .strict();

export type RaceParticipantInput = z.output<typeof RaceParticipantInputSchema>;
export type RaceParticipantsReplace = z.output<typeof RaceParticipantsReplaceSchema>;
