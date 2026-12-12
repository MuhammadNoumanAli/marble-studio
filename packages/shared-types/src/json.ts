export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

function normalize(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Canonical JSON does not support non-finite numbers");
    }
    return Object.is(value, -0) ? 0 : value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalize(item));
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const normalized: JsonObject = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item === undefined) {
        throw new TypeError(`Canonical JSON does not support undefined value at key "${key}"`);
      }
      normalized[key] = normalize(item);
    }
    return normalized;
  }

  throw new TypeError(`Canonical JSON does not support values of type ${typeof value}`);
}

/**
 * Serializes a JSON value with recursively sorted object keys, no insignificant
 * whitespace, and -0 normalized to 0. Used as the input to config hashing.
 * Runtime validation rejects non-JSON values (functions, symbols, bigint, NaN).
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(normalize(value));
}
