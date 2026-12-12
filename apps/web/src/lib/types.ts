import type { ProjectStatus } from "@marble-studio/shared-types";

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

export interface ApiErrorDetail {
  path: string;
  code: string;
  message: string;
}
