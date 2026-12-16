export const ProjectStatus = {
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  ARCHIVED: "ARCHIVED",
} as const;
export type ProjectStatus = (typeof ProjectStatus)[keyof typeof ProjectStatus];

export const RaceType = {
  LAST_STANDING: "LAST_STANDING",
  FINISH_LINE: "FINISH_LINE",
  MULTI_ROUND: "MULTI_ROUND",
  SURVIVAL: "SURVIVAL",
  TOURNAMENT: "TOURNAMENT",
} as const;
export type RaceType = (typeof RaceType)[keyof typeof RaceType];

export const RaceStatus = {
  DRAFT: "DRAFT",
  READY: "READY",
  SIMULATING: "SIMULATING",
  COMPLETED: "COMPLETED",
  ARCHIVED: "ARCHIVED",
} as const;
export type RaceStatus = (typeof RaceStatus)[keyof typeof RaceStatus];

export const SimulationRunStatus = {
  QUEUED: "QUEUED",
  RUNNING: "RUNNING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
} as const;
export type SimulationRunStatus = (typeof SimulationRunStatus)[keyof typeof SimulationRunStatus];

export const RenderJobType = {
  LONG_FORM: "LONG_FORM",
  SHORTS: "SHORTS",
} as const;
export type RenderJobType = (typeof RenderJobType)[keyof typeof RenderJobType];

export const RenderJobPreset = {
  DRAFT: "DRAFT",
  STANDARD: "STANDARD",
  FINAL: "FINAL",
  SHORTS: "SHORTS",
} as const;
export type RenderJobPreset = (typeof RenderJobPreset)[keyof typeof RenderJobPreset];

export const RenderJobStatus = {
  QUEUED: "QUEUED",
  PREPARING: "PREPARING",
  RENDERING: "RENDERING",
  MUXING: "MUXING",
  COMPLETED: "COMPLETED",
  CANCELLING: "CANCELLING",
  CANCELLED: "CANCELLED",
  FAILED: "FAILED",
} as const;
export type RenderJobStatus = (typeof RenderJobStatus)[keyof typeof RenderJobStatus];

export const YouTubeAccountStatus = {
  CONNECTED: "CONNECTED",
  REAUTH_REQUIRED: "REAUTH_REQUIRED",
  REVOKED: "REVOKED",
} as const;
export type YouTubeAccountStatus = (typeof YouTubeAccountStatus)[keyof typeof YouTubeAccountStatus];

export const YouTubeUploadStatus = {
  DRAFT: "DRAFT",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  UPLOADING: "UPLOADING",
  PROCESSING: "PROCESSING",
  PUBLISHED: "PUBLISHED",
  SCHEDULED: "SCHEDULED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
  RECONCILIATION_REQUIRED: "RECONCILIATION_REQUIRED",
} as const;
export type YouTubeUploadStatus = (typeof YouTubeUploadStatus)[keyof typeof YouTubeUploadStatus];

export const MediaAssetType = {
  FLAG: "FLAG",
  MODEL: "MODEL",
  ENVIRONMENT: "ENVIRONMENT",
  AUDIO_MUSIC: "AUDIO_MUSIC",
  AUDIO_SFX: "AUDIO_SFX",
  TEXTURE: "TEXTURE",
  FONT: "FONT",
  THUMBNAIL_BG: "THUMBNAIL_BG",
} as const;
export type MediaAssetType = (typeof MediaAssetType)[keyof typeof MediaAssetType];

export const ObstacleCategory = {
  ROTATING: "ROTATING",
  MOVING: "MOVING",
  STATIC: "STATIC",
  HAZARD: "HAZARD",
} as const;
export type ObstacleCategory = (typeof ObstacleCategory)[keyof typeof ObstacleCategory];
