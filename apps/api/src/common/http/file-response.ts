import { createReadStream } from "node:fs";
import { StreamableFile } from "@nestjs/common";
import type { Request, Response } from "express";
import { ifRangeMatches, parseByteRange, traceEtag } from "./range.js";

export interface ResolvedFile {
  path: string;
  bytes: number;
  checksum: string | null;
  name: string;
  contentType?: string;
}

/**
 * Serves an immutable local file with single-range support, ETag/If-Range and
 * HEAD-safe headers (docs/08 §8.5.10). Returns undefined for HEAD and for
 * unsatisfiable ranges; the caller decides whether an empty body is valid.
 */
export function serveResolvedFile(
  file: ResolvedFile,
  request: Request,
  response: Response,
  options: { contentType: string; disposition?: string; checksumHeader?: boolean },
): StreamableFile | undefined {
  const etag = traceEtag(file.checksum);
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("ETag", etag);
  response.setHeader("Content-Type", options.contentType);
  response.setHeader("Cache-Control", "no-store");
  if (options.disposition) {
    response.setHeader("Content-Disposition", options.disposition);
  }
  if (options.checksumHeader && file.checksum) {
    response.setHeader("X-Trace-Checksum", file.checksum);
  }

  const rangeHeader = request.headers.range;
  const ifRange = request.headers["if-range"] as string | undefined;
  const useRange = rangeHeader && ifRangeMatches(ifRange, etag) ? rangeHeader : undefined;
  const range = parseByteRange(useRange, file.bytes);

  if (range.kind === "unsatisfiable" || range.kind === "invalid") {
    response.status(range.kind === "unsatisfiable" ? 416 : 400);
    response.setHeader("Content-Range", `bytes */${file.bytes}`);
    response.setHeader("Content-Length", "0");
    return undefined;
  }
  if (range.kind === "partial") {
    response.status(206);
    response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${file.bytes}`);
    response.setHeader("Content-Length", String(range.end - range.start + 1));
    return request.method === "HEAD"
      ? undefined
      : new StreamableFile(createReadStream(file.path, { start: range.start, end: range.end }));
  }
  response.setHeader("Content-Length", String(file.bytes));
  return request.method === "HEAD" ? undefined : new StreamableFile(createReadStream(file.path));
}
