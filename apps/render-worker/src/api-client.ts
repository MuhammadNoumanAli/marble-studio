import type { RenderJobOptions } from "@marble-studio/shared-types";
import type { RenderClaimInput, RenderHeartbeatInput, RenderWorkerStatusInput } from "./types.js";

export interface ClaimJob {
  id: string;
  raceId: string;
  projectId: string;
  projectName: string;
  raceName: string;
  type: string;
  preset: string;
  width: number;
  height: number;
  fps: number;
  expectedFrames: number;
  durationSec: number;
  attempt: number;
  maxAttempts: number;
  logsPath: string | null;
  pageToken: string;
  tokenExpiresAt: string | null;
  /** Phase 8 overlay, audio and filename options (always defaults-normalized). */
  options: RenderJobOptions;
}

export interface ClaimRun {
  id: string;
  /** Content-derived run id written into the trace metadata. */
  traceRunId: string;
  seed: string;
  traceChecksum: string;
  traceBytes: number;
  snapshotCount: number;
  snapshotIntervalTicks: number;
  durationTicks: number;
  expectedFrames: number;
  traceUrl: string;
  eventsUrl: string;
  tracePath: string;
  eventsPath: string;
}

export interface ClaimParticipant {
  countryCode: string;
  displayName: string;
  seedIndex: number;
  colorPrimary: string;
}

export interface ClaimPayload {
  job: ClaimJob;
  run: ClaimRun;
  track: { id: string; name: string; config: unknown };
  participants: ClaimParticipant[];
  camera: { aspect: string; config: unknown } | null;
  result: unknown;
}

/**
 * A successful claim answers with the payload itself; an empty poll answers
 * `{ job: null }`. The client normalizes both into `ClaimPayload | null`.
 */
export type ClaimResponse = ClaimPayload | null;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, "")}/api${path}`;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(this.url(path), {
        ...init,
        headers: {
          "content-type": "application/json",
          "x-worker-token": this.token,
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = `${init.method ?? "GET"} ${path} failed with ${response.status}`;
        try {
          const payload = (await response.json()) as { message?: unknown };
          if (typeof payload.message === "string") {
            message = payload.message;
          }
        } catch {
          // Keep the status-based message.
        }
        throw new ApiError(message, response.status);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  async claim(input: RenderClaimInput): Promise<ClaimResponse> {
    const response = await this.request<ClaimPayload | { job: null }>("/internal/jobs/claim", {
      method: "POST",
      body: JSON.stringify(input),
    });
    // The queue answers `{ job: null }` when it has nothing to hand out; a
    // real payload always carries the run it renders.
    return response && "run" in response ? response : null;
  }

  heartbeat(
    id: string,
    input: RenderHeartbeatInput,
  ): Promise<{ cancelRequested: boolean; status: string }> {
    return this.request(`/internal/jobs/${id}/heartbeat`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  status(id: string, input: RenderWorkerStatusInput): Promise<unknown> {
    return this.request(`/internal/jobs/${id}/status`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  log(id: string, input: { workerId: string; line: string }): Promise<{ ok: true }> {
    return this.request(`/internal/jobs/${id}/log`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  /** Absolute URL for the page-token trace endpoints, used by the render page. */
  pageUrl(id: string, kind: "trace" | "events"): string {
    return this.url(`/internal/jobs/${id}/${kind}`);
  }

  renderPageUrl(pageUrl: string, jobId: string, token: string): string {
    const url = new URL(pageUrl);
    url.searchParams.set("jobId", jobId);
    url.searchParams.set("token", token);
    return url.toString();
  }
}
