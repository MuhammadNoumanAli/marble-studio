import type {
  AudioCatalogView,
  CameraSequenceV1,
  GlbUpload,
  ProjectCreate,
  ProjectUpdate,
  RaceCreate,
  RaceParticipantInput,
  RaceSimulateInput,
  RaceUpdate,
  RenderJobCreateInput,
  ThumbnailAssetUpload,
  ThumbnailCreate,
  ThumbnailExport,
  ThumbnailUpdate,
  TrackCreate,
  TrackUpdate,
  YoutubeUploadCreate,
  YoutubeUploadUpdate,
} from "@marble-studio/shared-types";
import type {
  ApiErrorDetail,
  AppSettings,
  CameraSequenceRecord,
  DashboardSummary,
  GlbUploadResult,
  HealthResponse,
  ProjectSummary,
  RaceParticipantRecord,
  RaceParticipantsSaveResult,
  RaceRunSummary,
  RaceSummary,
  RenderJobRecord,
  RunEventRecord,
  SeriesHeatRecord,
  ThumbnailAssetRecord,
  ThumbnailRecord,
  TrackRecord,
  VideoExportList,
  YouTubeAccountRecord,
  YouTubeConnectResponse,
  YouTubeDisconnectResponse,
  YouTubeUploadRecord,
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

async function requestBinary(path: string, label: string): Promise<ArrayBuffer> {
  const response = await fetch(`${API_ORIGIN}/api${path}`);
  if (!response.ok) {
    let message = `${label} request failed with status ${response.status}`;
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
  return response.arrayBuffer();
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
    update: (id: string, input: RaceUpdate) =>
      request<RaceSummary>(`/races/${id}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    simulate: (id: string, input: RaceSimulateInput = {}) =>
      request<RaceRunSummary>(`/races/${id}/simulate`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    runs: (id: string) => request<RaceRunSummary[]>(`/races/${id}/runs`),
    participants: {
      list: (raceId: string) => request<RaceParticipantRecord[]>(`/races/${raceId}/participants`),
      replace: (raceId: string, participants: RaceParticipantInput[]) =>
        request<RaceParticipantsSaveResult>(`/races/${raceId}/participants`, {
          method: "PUT",
          body: JSON.stringify({ participants }),
        }),
    },
  },
  tracks: {
    list: (projectId: string) => request<TrackRecord[]>(`/projects/${projectId}/tracks`),
    get: (id: string) => request<TrackRecord>(`/tracks/${id}`),
    create: (projectId: string, input: TrackCreate) =>
      request<TrackRecord>(`/projects/${projectId}/tracks`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: (id: string, input: TrackUpdate) =>
      request<TrackRecord>(`/tracks/${id}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    remove: (id: string) => request<{ id: string }>(`/tracks/${id}`, { method: "DELETE" }),
  },
  cameras: {
    get: (raceId: string) => request<CameraSequenceRecord>(`/races/${raceId}/camera`),
    save: (raceId: string, config: CameraSequenceV1) =>
      request<CameraSequenceRecord>(`/races/${raceId}/camera`, {
        method: "PUT",
        body: JSON.stringify({ config }),
      }),
    remove: (raceId: string) =>
      request<{ raceId: string }>(`/races/${raceId}/camera`, { method: "DELETE" }),
  },
  renderJobs: {
    list: (raceId?: string) =>
      request<RenderJobRecord[]>(
        `/render-jobs${raceId ? `?raceId=${encodeURIComponent(raceId)}` : ""}`,
      ),
    get: (id: string) => request<RenderJobRecord>(`/render-jobs/${id}`),
    create: (raceId: string, input: RenderJobCreateInput) =>
      request<RenderJobRecord>(`/races/${raceId}/render-jobs`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    cancel: (id: string) =>
      request<RenderJobRecord>(`/render-jobs/${id}/cancel`, { method: "POST" }),
    logsUrl: (id: string) => `${API_ORIGIN}/api/render-jobs/${id}/logs`,
    downloadUrl: (id: string) => `${API_ORIGIN}/api/render-jobs/${id}/download`,
  },
  audio: {
    assets: () => request<AudioCatalogView>("/audio/assets"),
    fileUrl: (id: string) => `${API_ORIGIN}/api/audio/assets/${encodeURIComponent(id)}/file`,
  },
  exports: {
    list: (projectId?: string) =>
      request<VideoExportList>(
        `/exports${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
      ),
    remove: (id: string) =>
      request<{ ok: true; id: string; fileRemoved: boolean }>(
        `/exports/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
  },
  thumbnails: {
    list: (projectId: string) =>
      request<ThumbnailRecord[]>(`/projects/${encodeURIComponent(projectId)}/thumbnails`),
    get: (id: string) => request<ThumbnailRecord>(`/thumbnails/${encodeURIComponent(id)}`),
    create: (projectId: string, input: ThumbnailCreate) =>
      request<ThumbnailRecord>(`/projects/${encodeURIComponent(projectId)}/thumbnails`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: (id: string, input: ThumbnailUpdate) =>
      request<ThumbnailRecord>(`/thumbnails/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    remove: (id: string) =>
      request<{ ok: true; id: string; filesRemoved: number }>(
        `/thumbnails/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    exportImage: (id: string, input: ThumbnailExport) =>
      request<ThumbnailRecord>(`/thumbnails/${encodeURIComponent(id)}/export`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    uploadAsset: (projectId: string, input: ThumbnailAssetUpload) =>
      request<{ asset: ThumbnailAssetRecord }>(
        `/projects/${encodeURIComponent(projectId)}/thumbnails/assets`,
        { method: "POST", body: JSON.stringify(input) },
      ),
    fileUrl: (id: string) => `${API_ORIGIN}/api/thumbnails/${encodeURIComponent(id)}/file`,
  },
  youtube: {
    connect: () => request<YouTubeConnectResponse>("/youtube/connect"),
    accounts: () => request<YouTubeAccountRecord[]>("/youtube/accounts"),
    disconnect: (id: string) =>
      request<YouTubeDisconnectResponse>(`/youtube/accounts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
  },
  uploads: {
    list: () => request<YouTubeUploadRecord[]>("/uploads"),
    get: (id: string) => request<YouTubeUploadRecord>(`/uploads/${encodeURIComponent(id)}`),
    create: (input: YoutubeUploadCreate) =>
      request<YouTubeUploadRecord>("/uploads", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: (id: string, input: YoutubeUploadUpdate) =>
      request<YouTubeUploadRecord>(`/uploads/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    approve: (id: string) =>
      request<YouTubeUploadRecord>(`/uploads/${encodeURIComponent(id)}/approve`, {
        method: "POST",
      }),
    cancel: (id: string) =>
      request<YouTubeUploadRecord>(`/uploads/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
      }),
    reconcile: (id: string) =>
      request<YouTubeUploadRecord>(`/uploads/${encodeURIComponent(id)}/reconcile`, {
        method: "POST",
        body: JSON.stringify({ confirmNoVideoCreated: true }),
      }),
  },
  media: {
    uploadGlb: (projectId: string, input: GlbUpload) =>
      request<GlbUploadResult>(`/projects/${projectId}/media/glb`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    fileUrl: (id: string) => `${API_ORIGIN}/api/media/${id}`,
  },
  runs: {
    get: (id: string) => request<RaceRunSummary>(`/runs/${id}`),
    events: (id: string) =>
      request<{ runId: string; events: RunEventRecord[] }>(`/runs/${id}/events`),
    heats: (id: string) => request<SeriesHeatRecord[]>(`/runs/${id}/heats`),
    trace: (id: string) => requestBinary(`/runs/${id}/trace`, "Trace"),
    /** Raw JSONL event sidecar used to verify the combined trace checksum. */
    rawEvents: (id: string) => requestBinary(`/runs/${id}/events/raw`, "Trace events"),
  },
};
