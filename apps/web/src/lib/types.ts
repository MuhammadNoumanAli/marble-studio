import type {
  MarbleMaterial,
  ProjectStatus,
  RaceStatus,
  RaceType,
} from "@marble-studio/shared-types";

export interface HealthResponse {
  status: "ok";
  database: "ok";
  apiVersion: string;
  nodeVersion: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  _count: {
    races: number;
    tracks: number;
    thumbnails: number;
  };
}

export interface RecentProject {
  id: string;
  name: string;
  status: ProjectStatus;
  updatedAt: string;
  _count: {
    races: number;
    tracks: number;
  };
}

export interface RecentExport {
  id: string;
  relativePath: string;
  bytes: number;
  createdAt: string;
  race: {
    id: string;
    name: string;
    projectId: string;
    project: { name: string };
  };
}

export interface DashboardSummary {
  counts: {
    projects: number;
    races: number;
    completedVideos: number;
    queuedRenderJobs: number;
    activeRenderJobs: number;
    failedRenderJobs: number;
    publishedUploads: number;
  };
  storage: {
    totalBytes: number;
    exportBytes: number;
  };
  recentProjects: RecentProject[];
  recentExports: RecentExport[];
}

export interface AppSettings {
  api: { host: string; port: number; webOrigin: string; logLevel: string };
  storage: { root: string };
  ffmpeg: { pathConfigured: boolean; encoderPreference: string };
  worker: { tokenConfigured: boolean };
  security: { tokenEncryptionKeyConfigured: boolean };
  nodeVersion: string;
}

export interface RaceSummary {
  id: string;
  projectId: string;
  name: string;
  description: string;
  raceType: RaceType;
  status: RaceStatus;
  seed: string;
  participantCount: number;
  configHash: string;
  createdAt: string;
  updatedAt: string;
  track: { id: string; name: string } | null;
  _count: {
    participants: number;
    simulationRuns: number;
    renderJobs: number;
  };
}

export interface RaceParticipantRecord {
  id: string;
  countryCode: string;
  displayName: string;
  seedIndex: number;
  marbleSize: number;
  marbleMass: number;
  colorPrimary: string;
  colorSecondary: string | null;
  material: MarbleMaterial;
}

export interface RaceParticipantsSaveResult {
  participantCount: number;
  configHash: string;
  participants: RaceParticipantRecord[];
}

export interface ApiErrorDetail {
  path: string;
  code: string;
  message: string;
}
