import type {
  ProjectCreate,
  ProjectUpdate,
  RaceCreate,
  RaceParticipantInput,
} from "@marble-studio/shared-types";
import type {
  ApiErrorDetail,
  AppSettings,
  DashboardSummary,
  HealthResponse,
  ProjectSummary,
  RaceParticipantRecord,
  RaceParticipantsSaveResult,
  RaceSummary,
} from "./types";

export const API_ORIGIN = import.meta.env.VITE_API_URL ?? "http://127.0.0.1:4000";

export class ApiError extends Error {
  readonly status: number;
  readonly details?: ApiErrorDetail[];

  constructor(message: string, status: number, details?: ApiErrorDetail[]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${API_ORIGIN}/api${path}`, { ...init, headers });

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    let details: ApiErrorDetail[] | undefined;
    try {
      const payload: unknown = await response.json();
      if (payload && typeof payload === "object") {
        const record = payload as { message?: unknown; details?: unknown };
        if (typeof record.message === "string") {
          message = record.message;
        }
        if (Array.isArray(record.details)) {
          details = record.details as ApiErrorDetail[];
        }
      }
    } catch {
      // Keep the status-based message when the body is not JSON.
    }
    throw new ApiError(message, response.status, details);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>("/health"),
  dashboard: () => request<DashboardSummary>("/dashboard"),
  settings: () => request<AppSettings>("/settings"),
  projects: {
    list: () => request<ProjectSummary[]>("/projects"),
    get: (id: string) => request<ProjectSummary>(`/projects/${id}`),
    create: (input: ProjectCreate) =>
      request<ProjectSummary>("/projects", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: ProjectUpdate) =>
      request<ProjectSummary>(`/projects/${id}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    remove: (id: string) => request<{ id: string }>(`/projects/${id}`, { method: "DELETE" }),
  },
  races: {
    list: (projectId: string) => request<RaceSummary[]>(`/projects/${projectId}/races`),
    get: (id: string) => request<RaceSummary>(`/races/${id}`),
    create: (projectId: string, input: RaceCreate) =>
      request<RaceSummary>(`/projects/${projectId}/races`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    remove: (id: string) => request<{ id: string }>(`/races/${id}`, { method: "DELETE" }),
    participants: {
      list: (raceId: string) => request<RaceParticipantRecord[]>(`/races/${raceId}/participants`),
      replace: (raceId: string, participants: RaceParticipantInput[]) =>
        request<RaceParticipantsSaveResult>(`/races/${raceId}/participants`, {
          method: "PUT",
          body: JSON.stringify({ participants }),
        }),
    },
  },
};
