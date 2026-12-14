import { InternalServerErrorException } from "@nestjs/common";

/**
 * Parses a JSON column that was written by this service. A corrupt row is a
 * server-side data defect, so it surfaces as a 500 with an actionable message
 * instead of an unhandled `SyntaxError` or a silently empty value.
 */
export function parseStoredJson<T>(value: string, description: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new InternalServerErrorException(
      `Stored ${description} is corrupted; re-simulate the race`,
    );
  }
}

/** Parses a JSON column that must contain only participant id strings. */
export function parseStoredIdArray(value: string, description: string): string[] {
  const parsed = parseStoredJson<unknown>(value, description);
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string")) {
    throw new InternalServerErrorException(
      `Stored ${description} is not a participant id array; re-simulate the race`,
    );
  }
  return parsed;
}
