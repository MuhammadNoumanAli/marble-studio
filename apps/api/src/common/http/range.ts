/**
 * Single-range HTTP byte-range handling for immutable trace files (docs/08
 * §8.5.10). Multipart ranges are rejected rather than half-implemented.
 */

export type ByteRangeResult =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable"; reason: string }
  | { kind: "invalid"; reason: string };

export function parseByteRange(header: string | undefined, size: number): ByteRangeResult {
  if (!header) {
    return { kind: "full" };
  }
  if (!header.startsWith("bytes=")) {
    return { kind: "invalid", reason: "Only byte ranges are supported" };
  }
  const spec = header.slice("bytes=".length).trim();
  if (spec.includes(",")) {
    return { kind: "invalid", reason: "Multipart ranges are not supported" };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { kind: "invalid", reason: "Range is not a single byte interval" };
  }
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (startText === "" && endText === "") {
    return { kind: "invalid", reason: "Range has no bounds" };
  }
  if (size <= 0) {
    return { kind: "unsatisfiable", reason: "File is empty" };
  }
  if (startText === "") {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: "unsatisfiable", reason: "Suffix length must be positive" };
    }
    return { kind: "partial", start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0) {
    return { kind: "invalid", reason: "Range start is not a valid offset" };
  }
  if (start >= size) {
    return { kind: "unsatisfiable", reason: "Range starts beyond the file" };
  }
  if (endText === "") {
    return { kind: "partial", start, end: size - 1 };
  }
  const end = Number(endText);
  if (!Number.isSafeInteger(end) || end < start) {
    return { kind: "invalid", reason: "Range end precedes the start" };
  }
  return { kind: "partial", start, end: Math.min(end, size - 1) };
}

/** `If-Range` only repeats the range when the validator still matches. */
export function ifRangeMatches(header: string | undefined, etag: string): boolean {
  if (!header) {
    return true;
  }
  const value = header.trim();
  return value === etag || value === `W/${etag}`;
}

export function traceEtag(checksum: string | null): string {
  return `"${checksum ?? "unknown"}"`;
}
