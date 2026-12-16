export type GoogleErrorCategory =
  "auth" | "quota" | "rate_limit" | "not_found" | "invalid" | "server" | "unknown";

export interface ParsedGoogleError {
  status: number;
  reason: string | null;
  message: string;
}

const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded", "uploadLimitExceeded"]);
const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const AUTH_REASONS = new Set([
  "invalid_grant",
  "invalid_token",
  "unauthorized",
  "authError",
  "invalidCredentials",
  "insufficientPermissions",
]);

/** Extracts a safe, structured error from a Google API JSON or OAuth error body. */
export function parseGoogleError(status: number, bodyText: string): ParsedGoogleError {
  let reason: string | null = null;
  let message = "";
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const error = record.error;
      if (typeof error === "string") {
        reason = error;
        if (typeof record.error_description === "string") {
          message = record.error_description;
        }
      } else if (error && typeof error === "object") {
        const nested = error as Record<string, unknown>;
        if (typeof nested.message === "string") {
          message = nested.message;
        }
        if (typeof nested.status === "string" && !reason) {
          reason = nested.status;
        }
        if (Array.isArray(nested.errors)) {
          for (const entry of nested.errors) {
            if (entry && typeof entry === "object") {
              const item = entry as Record<string, unknown>;
              if (typeof item.reason === "string" && item.reason.length > 0) {
                reason = item.reason;
                break;
              }
            }
          }
        }
        if (Array.isArray(nested.details)) {
          for (const entry of nested.details) {
            if (entry && typeof entry === "object") {
              const item = entry as Record<string, unknown>;
              if (typeof item.reason === "string" && item.reason.length > 0) {
                reason = reason ?? item.reason;
                break;
              }
            }
          }
        }
      }
    }
  } catch {
    // Non-JSON error body: keep the generic message below.
  }
  if (!message) {
    message = `Google API request failed with HTTP ${status}`;
  }
  return { status, reason, message };
}

export function categorizeGoogleError(status: number, reason: string | null): GoogleErrorCategory {
  if (reason && QUOTA_REASONS.has(reason)) {
    return "quota";
  }
  if (status === 429 || (reason && RATE_LIMIT_REASONS.has(reason))) {
    return "rate_limit";
  }
  if (status === 401 || (reason && AUTH_REASONS.has(reason))) {
    return "auth";
  }
  if (status === 404) {
    return "not_found";
  }
  if (status >= 500) {
    return "server";
  }
  if (status >= 400 && status < 500) {
    return "invalid";
  }
  return "unknown";
}

export function isRetryableGoogleError(status: number, reason: string | null): boolean {
  const category = categorizeGoogleError(status, reason);
  return category === "rate_limit" || category === "server";
}

export function describeGoogleError(
  status: number,
  reason: string | null,
  message: string,
): string {
  const category = categorizeGoogleError(status, reason);
  switch (reason) {
    case "quotaExceeded":
      return "YouTube API quota exceeded. Wait for the daily quota reset (midnight Pacific Time) or use another Google Cloud project.";
    case "dailyLimitExceeded":
    case "uploadLimitExceeded":
      return "YouTube daily upload limit reached. Try again after the limit resets (midnight Pacific Time).";
    case "rateLimitExceeded":
    case "userRateLimitExceeded":
      return "YouTube rate limit reached. Wait a moment and retry the upload.";
    case "invalid_grant":
      return "Google rejected the stored authorization. Reconnect the YouTube channel.";
    case "insufficientPermissions":
      return "Google denied the required YouTube permission. Reconnect the channel and grant all requested scopes.";
    default:
      break;
  }
  if (category === "auth") {
    return status === 401
      ? "Google rejected the stored authorization. Reconnect the YouTube channel."
      : `Google denied access: ${truncate(message)}`;
  }
  if (category === "not_found") {
    return `YouTube resource was not found: ${truncate(message)}`;
  }
  if (category === "quota") {
    return `YouTube API quota exceeded: ${truncate(message)}`;
  }
  if (category === "rate_limit") {
    return `YouTube rate limit reached: ${truncate(message)}`;
  }
  if (category === "server") {
    return `YouTube is temporarily unavailable (HTTP ${status}). Retry the upload.`;
  }
  return `YouTube request failed (HTTP ${status}): ${truncate(message)}`;
}

function truncate(message: string): string {
  const singleLine = message.replace(/\s+/g, " ").trim();
  return singleLine.length > 240 ? `${singleLine.slice(0, 237)}...` : singleLine;
}

export class GoogleApiError extends Error {
  readonly status: number;
  readonly reason: string | null;
  readonly category: GoogleErrorCategory;
  readonly retryable: boolean;
  readonly safeMessage: string;

  constructor(status: number, bodyText: string) {
    const parsed = parseGoogleError(status, bodyText);
    const safeMessage = describeGoogleError(parsed.status, parsed.reason, parsed.message);
    super(safeMessage);
    this.name = "GoogleApiError";
    this.status = parsed.status;
    this.reason = parsed.reason;
    this.category = categorizeGoogleError(parsed.status, parsed.reason);
    this.retryable = isRetryableGoogleError(parsed.status, parsed.reason);
    this.safeMessage = safeMessage;
  }

  /** True when the user must reconnect the channel to restore access. */
  get requiresReauth(): boolean {
    return this.category === "auth";
  }
}

export class GoogleNetworkError extends Error {
  readonly retryable = true;

  constructor(message: string) {
    super(message);
    this.name = "GoogleNetworkError";
  }
}

/**
 * Raised when YouTube accepted/completed an upload request but the response
 * did not carry a reliable video id. The video may exist remotely, so callers
 * must not blindly re-upload; the upload is routed to manual reconciliation.
 */
export class GoogleCompletionError extends Error {
  constructor(
    message = "YouTube completed the upload without returning a video id. Check YouTube Studio before retrying.",
  ) {
    super(message);
    this.name = "GoogleCompletionError";
  }
}

/**
 * Raised when a resumable upload protocol response is malformed or internally
 * inconsistent (for example an offset past the declared file size).
 */
export class GoogleProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleProtocolError";
  }
}

/** Raised when a caller cancelled the upload (user cancel or account disconnect). */
export class GoogleCancelledError extends Error {
  constructor() {
    super("Upload was cancelled");
    this.name = "GoogleCancelledError";
  }
}
