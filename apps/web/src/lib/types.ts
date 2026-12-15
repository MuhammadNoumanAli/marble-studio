import type {
  CameraAspect,
  GlbValidationReport,
  MarbleMaterial,
  ProjectStatus,
  RaceStatus,
  RaceType,
  RenderJobOptions,
  YoutubeAccountStatus,
  YoutubePrivacyStatus,
  YoutubeUploadStatus,
} from "@marble-studio/shared-types";
import type { RaceEvent, RaceResult } from "@marble-studio/race-engine";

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
  placement?: number | null;
  eliminatedTick?: number | null;
  isWinner?: boolean;
}

export type SimulationRunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";

/** A persisted RaceResult plus the identity of the simulation that produced it. */
export interface StoredRunResult extends RaceResult {
  seed: string;
  simulationVersion: string;
  configHash: string;
  fixedTimestep: number;
  trace: {
    /** Combined checksum over the `.mst` file and the event sidecar. */
    checksum: string;
    /** Combined bundle size: `.mst` bytes plus event sidecar bytes. */
    bytes: number;
    frameCount: number;
    snapshotCount: number;
    metadataBytes: number;
    footerChecksum: string;
    dtSeconds: number;
  };
  eventCount: number;
}

export interface RaceRunSummary {
  id: string;
  raceId: string;
  status: SimulationRunStatus;
  seed: string;
  simulationVersion: string;
  configHash: string;
  fixedTimestep: number;
  frameCount: number | null;
  durationTicks: number | null;
  traceBytes: number | null;
  traceChecksum: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  traceUrl: string;
  eventsUrl: string;
  eventsFileUrl: string;
  heatsUrl: string;
  track: { id: string; name: string; configHash: string } | null;
  result: StoredRunResult | null;
  reused: boolean;
}

export interface SeriesHeatRecord {
  id: string;
  runId: string;
  round: number;
  heat: number;
  bye: boolean;
  status: string;
  participantIds: string[];
  advancedParticipantIds: string[];
  startTick: number;
  endTick: number;
  countdownTicks: number;
  result: RaceResult;
  createdAt: string;
}

export interface RunEventRecord extends RaceEvent {
  seconds: number;
}

export interface RaceParticipantsSaveResult {
  participantCount: number;
  configHash: string;
  participants: RaceParticipantRecord[];
}

export interface CameraSequenceRecord {
  id: string;
  raceId: string;
  projectId: string;
  aspect: CameraAspect;
  configJson: string;
  configHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface TrackRecord {
  id: string;
  projectId: string;
  name: string;
  description: string;
  configVersion: number;
  configJson: string;
  configHash: string;
  createdAt: string;
  updatedAt: string;
  _count?: { races: number };
}

export interface MediaAssetRecord {
  id: string;
  projectId: string | null;
  type: string;
  name: string;
  relativePath: string;
  mimeType: string;
  bytes: number;
  checksum: string;
  metadataJson: string;
  createdAt: string;
}

export interface GlbUploadResult {
  mediaAsset: MediaAssetRecord;
  report: GlbValidationReport;
}

export interface RenderJobExportRecord {
  relativePath: string;
  bytes: number;
  checksum: string;
  durationSec: number;
}

/** A render job as presented by the API's render-jobs controller. */
export interface RenderJobRecord {
  id: string;
  raceId: string;
  projectId: string;
  raceName: string;
  projectName: string;
  simulationRunId: string | null;
  type: string;
  preset: string;
  width: number;
  height: number;
  fps: number;
  status: string;
  stage: string | null;
  progress: number;
  attempt: number;
  maxAttempts: number;
  workerId: string | null;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  heartbeatAt: string | null;
  finishedAt: string | null;
  durationSec: number | null;
  options: RenderJobOptions;
  logsUrl: string;
  downloadUrl: string | null;
  export: RenderJobExportRecord | null;
}

/** A validated MP4 export listed by `GET /api/exports`. */
export interface VideoExportRecord {
  id: string;
  renderJobId: string;
  raceId: string;
  raceName: string;
  projectId: string;
  projectName: string;
  relativePath: string;
  format: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  bytes: number;
  checksum: string;
  createdAt: string;
  downloadUrl: string;
}

export interface VideoExportList {
  exports: VideoExportRecord[];
  totals: {
    count: number;
    bytes: number;
  };
}

/** A saved 1280×720 thumbnail config plus its latest export metadata. */
export interface ThumbnailRecord {
  id: string;
  projectId: string;
  raceId: string | null;
  race: { id: string; name: string } | null;
  name: string;
  width: number;
  height: number;
  configVersion: number;
  configJson: string;
  configHash: string;
  previewPath: string | null;
  exportPath: string | null;
  exportFormat: string | null;
  exportBytes: number | null;
  exportChecksum: string | null;
  exportedAt: string | null;
  createdAt: string;
  updatedAt: string;
  exportUrl: string | null;
}

export interface ThumbnailAssetRecord {
  id: string;
  projectId: string;
  type: string;
  name: string;
  mimeType: string;
  bytes: number;
  checksum: string;
  width: number;
  height: number;
  source: string;
  url: string;
}

export interface ApiErrorDetail {
  path: string;
  code: string;
  message: string;
}

export interface YouTubeConnectResponse {
  authorizationUrl: string;
  state: string;
  expiresAt: string;
  scopes: string[];
}

export interface YouTubeAccountRecord {
  id: string;
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
  status: YoutubeAccountStatus;
  scopes: string[];
  tokenExpiresAt: string;
  channelUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface YouTubeDisconnectResponse {
  ok: true;
  account: YouTubeAccountRecord;
}

export interface YouTubeUploadAccount {
  id: string;
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
  status: YoutubeAccountStatus;
}

export interface YouTubeUploadVideoExport {
  id: string;
  renderJobId: string;
  raceId: string;
  raceName: string;
  projectId: string;
  projectName: string;
  relativePath: string;
  format: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  bytes: number;
  checksum: string;
  createdAt: string;
  downloadUrl: string;
}

export interface YouTubeUploadThumbnail {
  id: string;
  name: string;
  projectId: string;
  exportFormat: string | null;
  exportBytes: number | null;
  exportChecksum: string | null;
  exportedAt: string | null;
  exportUrl: string | null;
}

export interface YouTubeUploadRecord {
  id: string;
  accountId: string;
  account: YouTubeUploadAccount;
  videoExportId: string;
  videoExport: YouTubeUploadVideoExport | null;
  thumbnailId: string | null;
  thumbnail: YouTubeUploadThumbnail | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  status: YoutubeUploadStatus;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  playlistId: string | null;
  privacyStatus: YoutubePrivacyStatus;
  publishAt: string | null;
  progress: number;
  errorMessage: string | null;
  approvedAt: string | null;
  uploadedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
