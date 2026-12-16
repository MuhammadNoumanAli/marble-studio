import {
  YOUTUBE_CATEGORIES,
  YOUTUBE_CATEGORY_IDS,
  YOUTUBE_DESCRIPTION_MAX_LENGTH,
  YOUTUBE_MAX_TAG_CHARS,
  YOUTUBE_MAX_TAGS,
  YOUTUBE_TAG_MAX_LENGTH,
  YOUTUBE_TITLE_MAX_LENGTH,
  isActiveYoutubeUploadStatus,
  type YoutubeAccountStatus,
  type YoutubeCategoryId,
  type YoutubePrivacyStatus,
  type YoutubeUploadStatus,
} from "@marble-studio/shared-types";
import type { YouTubeUploadRecord } from "../../lib/types";

export type StatusBadgeVariant =
  "default" | "secondary" | "outline" | "destructive" | "success" | "warning";

export interface ParsedTags {
  tags: string[];
  error: string | null;
}

export function parseTagsInput(raw: string): ParsedTags {
  const tags = raw
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (tags.length > YOUTUBE_MAX_TAGS) {
    return { tags, error: `At most ${YOUTUBE_MAX_TAGS} tags are allowed (found ${tags.length})` };
  }
  const tooLong = tags.find((tag) => tag.length > YOUTUBE_TAG_MAX_LENGTH);
  if (tooLong) {
    return {
      tags,
      error: `Each tag must be at most ${YOUTUBE_TAG_MAX_LENGTH} characters (found ${tooLong.length})`,
    };
  }
  const total = tags.reduce((sum, tag) => sum + tag.length, 0);
  if (total > YOUTUBE_MAX_TAG_CHARS) {
    return {
      tags,
      error: `Tags total ${total} characters; the limit is ${YOUTUBE_MAX_TAG_CHARS}`,
    };
  }
  return { tags, error: null };
}

export function formatTagsInput(tags: readonly string[]): string {
  return tags.join(", ");
}

const LOCAL_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function toDateTimeLocalValue(iso: string | Date | null | undefined): string {
  if (!iso) {
    return "";
  }
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function parseLocalSchedule(value: string): { iso: string | null; error: string | null } {
  const trimmed = value.trim();
  if (!trimmed) {
    return { iso: null, error: null };
  }
  if (!LOCAL_DATE_TIME_PATTERN.test(trimmed)) {
    return { iso: null, error: "Enter a valid schedule date and time" };
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return { iso: null, error: "Enter a valid schedule date and time" };
  }
  return { iso: date.toISOString(), error: null };
}

export interface DraftFormValues {
  accountId: string;
  videoExportId: string;
  thumbnailId: string;
  title: string;
  description: string;
  tagsInput: string;
  categoryId: string;
  playlistId: string;
  privacyStatus: YoutubePrivacyStatus;
  publishAtLocal: string;
}

export interface DraftFormErrors {
  accountId?: string;
  videoExportId?: string;
  title?: string;
  description?: string;
  tags?: string;
  categoryId?: string;
  playlistId?: string;
  publishAt?: string;
}

export interface ValidatedDraftForm {
  accountId: string;
  videoExportId: string;
  thumbnailId: string | null;
  title: string;
  description: string;
  tags: string[];
  categoryId: YoutubeCategoryId;
  playlistId: string | null;
  privacyStatus: YoutubePrivacyStatus;
  publishAt: string | null;
}

const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function validatePlaylistId(raw: string): { value: string | null; error: string | null } {
  const playlistId = raw.trim();
  if (playlistId && !PLAYLIST_ID_PATTERN.test(playlistId)) {
    return {
      value: null,
      error: "Playlist ID may only contain letters, digits, underscores and hyphens (max 64)",
    };
  }
  return { value: playlistId || null, error: null };
}

export const VIDEO_ALREADY_EXISTS_NOTE =
  "A YouTube video already exists for this upload. Channel, title, description, tags, category, privacy and schedule are locked to avoid creating a duplicate video; only the thumbnail and playlist can be updated. Create a new upload draft for other changes.";

export function validateDraftForm(
  values: DraftFormValues,
  options: { now?: number } = {},
): { errors: DraftFormErrors; value: ValidatedDraftForm | null } {
  const errors: DraftFormErrors = {};
  const now = options.now ?? Date.now();

  if (!values.accountId) {
    errors.accountId = "Select a YouTube channel";
  }
  if (!values.videoExportId) {
    errors.videoExportId = "Select a video export";
  }
  const title = values.title.trim();
  if (!title) {
    errors.title = "Title is required";
  } else if (title.length > YOUTUBE_TITLE_MAX_LENGTH) {
    errors.title = `Title must be at most ${YOUTUBE_TITLE_MAX_LENGTH} characters`;
  }
  if (values.description.length > YOUTUBE_DESCRIPTION_MAX_LENGTH) {
    errors.description = `Description must be at most ${YOUTUBE_DESCRIPTION_MAX_LENGTH} characters`;
  }
  const parsedTags = parseTagsInput(values.tagsInput);
  if (parsedTags.error) {
    errors.tags = parsedTags.error;
  }
  if (!(YOUTUBE_CATEGORY_IDS as readonly string[]).includes(values.categoryId)) {
    errors.categoryId = "Choose a YouTube category";
  }
  const playlistValidation = validatePlaylistId(values.playlistId);
  const playlistId = playlistValidation.value;
  if (playlistValidation.error) {
    errors.playlistId = playlistValidation.error;
  }
  const schedule = parseLocalSchedule(values.publishAtLocal);
  if (schedule.error) {
    errors.publishAt = schedule.error;
  } else if (schedule.iso) {
    if (values.privacyStatus !== "private") {
      errors.publishAt = "Scheduled uploads must remain private until their publish time";
    } else if (new Date(schedule.iso).getTime() <= now) {
      errors.publishAt = "Scheduled publish time must be in the future";
    }
  }

  if (Object.values(errors).some((message) => message !== undefined)) {
    return { errors, value: null };
  }
  return {
    errors,
    value: {
      accountId: values.accountId,
      videoExportId: values.videoExportId,
      thumbnailId: values.thumbnailId || null,
      title,
      description: values.description,
      tags: parsedTags.tags,
      categoryId: values.categoryId as YoutubeCategoryId,
      playlistId,
      privacyStatus: values.privacyStatus,
      publishAt: schedule.iso,
    },
  };
}

export const APPROVABLE_UPLOAD_STATUSES = ["DRAFT", "FAILED", "CANCELLED"] as const;

export function canApproveStatus(status: string): boolean {
  return (APPROVABLE_UPLOAD_STATUSES as readonly string[]).includes(status);
}

export function isCancellableStatus(status: string): boolean {
  return status === "DRAFT" || isActiveYoutubeUploadStatus(status);
}

export const EDITABLE_UPLOAD_STATUSES = ["DRAFT", "FAILED", "CANCELLED"] as const;

export function canEditUploadStatus(status: string): boolean {
  return (EDITABLE_UPLOAD_STATUSES as readonly string[]).includes(status);
}

export function canReconcileStatus(status: string): boolean {
  return status === "RECONCILIATION_REQUIRED";
}

export type ApprovableUpload = Pick<
  YouTubeUploadRecord,
  "status" | "account" | "videoExport" | "thumbnailId" | "thumbnail" | "publishAt" | "privacyStatus"
>;

export function approvalBlocker(record: ApprovableUpload, now = Date.now()): string | null {
  if (!canApproveStatus(record.status)) {
    if (isActiveYoutubeUploadStatus(record.status)) {
      return "This upload is already in progress.";
    }
    if (record.status === "PUBLISHED" || record.status === "SCHEDULED") {
      return "This upload is already on YouTube.";
    }
    if (record.status === "RECONCILIATION_REQUIRED") {
      return "This upload requires manual reconciliation. Check YouTube Studio before retrying.";
    }
    return "This upload cannot be approved.";
  }
  if (record.account.status === "REAUTH_REQUIRED") {
    return "Reconnect the YouTube channel before approving this upload.";
  }
  if (record.account.status === "REVOKED") {
    return "The YouTube channel is disconnected. Reconnect it before approving this upload.";
  }
  if (record.account.status !== "CONNECTED") {
    return "Connect the YouTube channel before approving this upload.";
  }
  if (!record.videoExport) {
    return "The source video export no longer exists. Create a new draft with another export.";
  }
  if (record.thumbnailId && !record.thumbnail) {
    return "The selected thumbnail was deleted. Edit the draft to replace or clear it.";
  }
  if (record.thumbnail && record.thumbnail.projectId !== record.videoExport.projectId) {
    return "The selected thumbnail belongs to another project. Edit the draft to choose a matching thumbnail.";
  }
  if (record.thumbnail && !record.thumbnail.exportUrl) {
    return "The selected thumbnail has not been exported yet. Export it from Thumbnail Studio.";
  }
  if (record.publishAt) {
    if (record.privacyStatus !== "private") {
      return "Scheduled uploads must remain private. Edit the draft before approving.";
    }
    const time = new Date(record.publishAt).getTime();
    if (!Number.isFinite(time) || time <= now) {
      return "The scheduled publish time is in the past. Edit the draft to pick a new time.";
    }
  }
  return null;
}

export function uploadStatusLabel(status: YoutubeUploadStatus | string): string {
  switch (status) {
    case "DRAFT":
      return "Draft";
    case "AWAITING_APPROVAL":
      return "Awaiting approval";
    case "UPLOADING":
      return "Uploading";
    case "PROCESSING":
      return "Processing";
    case "PUBLISHED":
      return "Published";
    case "SCHEDULED":
      return "Scheduled";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
    case "RECONCILIATION_REQUIRED":
      return "Reconciliation required";
    default:
      return status;
  }
}

export function uploadStatusVariant(status: string): StatusBadgeVariant {
  switch (status) {
    case "PUBLISHED":
    case "SCHEDULED":
      return "success";
    case "FAILED":
      return "destructive";
    case "CANCELLED":
      return "secondary";
    case "DRAFT":
      return "outline";
    case "AWAITING_APPROVAL":
      return "warning";
    case "RECONCILIATION_REQUIRED":
      return "warning";
    default:
      return "default";
  }
}

export function uploadStageText(status: string, progress: number): string {
  switch (status) {
    case "DRAFT":
      return "Draft stored locally. Nothing has been uploaded to YouTube.";
    case "AWAITING_APPROVAL":
      return "Approved; waiting for the upload to start.";
    case "UPLOADING":
      return progress >= 90
        ? "Finalizing the video upload with YouTube."
        : "Uploading video bytes resumably to YouTube.";
    case "PROCESSING":
      if (progress >= 98) {
        return "Adding the video to the playlist.";
      }
      if (progress >= 95) {
        return "Thumbnail set; finishing up.";
      }
      return "Setting the thumbnail and preparing the published record.";
    case "PUBLISHED":
      return "Published on YouTube.";
    case "SCHEDULED":
      return "Scheduled on YouTube for the chosen publish time.";
    case "FAILED":
      return "Upload failed. Review the error and approve again to retry.";
    case "CANCELLED":
      return "Upload cancelled. The record is kept in history.";
    case "RECONCILIATION_REQUIRED":
      return "Upload state could not be confirmed after a restart. Check YouTube Studio before reconciling or creating another upload.";
    default:
      return status;
  }
}

export function accountStatusLabel(status: YoutubeAccountStatus | string): string {
  switch (status) {
    case "CONNECTED":
      return "Connected";
    case "REAUTH_REQUIRED":
      return "Reconnect required";
    case "REVOKED":
      return "Disconnected";
    default:
      return status;
  }
}

export function accountStatusVariant(status: string): StatusBadgeVariant {
  switch (status) {
    case "CONNECTED":
      return "success";
    case "REAUTH_REQUIRED":
      return "warning";
    default:
      return "secondary";
  }
}

export function privacyLabel(privacy: YoutubePrivacyStatus | string): string {
  switch (privacy) {
    case "private":
      return "Private";
    case "unlisted":
      return "Unlisted";
    case "public":
      return "Public";
    default:
      return privacy;
  }
}

export function privacyVariant(privacy: YoutubePrivacyStatus | string): StatusBadgeVariant {
  switch (privacy) {
    case "private":
      return "secondary";
    case "unlisted":
      return "outline";
    case "public":
      return "warning";
    default:
      return "outline";
  }
}

export function categoryLabel(categoryId: string): string {
  const category = YOUTUBE_CATEGORIES.find((entry) => entry.id === categoryId);
  return category ? `${category.name} (${categoryId})` : `Category ${categoryId}`;
}

export type NoticeKind = "success" | "warning" | "error";

export interface OAuthNotice {
  kind: NoticeKind;
  text: string;
}

export const REAUTH_NOTICE =
  "Reconnect this channel to continue uploading. Drafts and upload history are retained.";

const OAUTH_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  access_denied: "Google authorization was cancelled. No channel was connected.",
  invalid_state:
    "The YouTube authorization response was invalid or had already been used. Start the connection again.",
  expired_state: "The YouTube authorization request expired. Start the connection again.",
  missing_code: "Google did not return an authorization code. Start the connection again.",
  missing_refresh_token:
    "Google did not return an offline refresh token. Remove Marble Studio's access in your Google account settings and connect again.",
  channel_not_found:
    "No YouTube channel is attached to that Google account. Choose an account with a channel and try again.",
  google_unreachable:
    "Could not reach Google to finish connecting the channel. Check the network connection and try again.",
  encryption_unavailable:
    "YouTube token encryption is not configured. Set TOKEN_ENCRYPTION_KEY on the API server and try again.",
  oauth_exchange_failed:
    "Google rejected the authorization code. Check the OAuth client settings and try again.",
  oauth_failed: "Connecting the YouTube channel failed. Try again.",
};

export function oauthNoticeFromSearch(params: {
  get(name: string): string | null;
}): OAuthNotice | null {
  if (params.get("connected") === "1") {
    return {
      kind: "success",
      text: "YouTube channel connected. Tokens are encrypted on the server and never shown in the browser.",
    };
  }
  const errorCode = params.get("error");
  if (!errorCode) {
    return null;
  }
  return {
    kind: "error",
    text: OAUTH_ERROR_MESSAGES[errorCode] ?? OAUTH_ERROR_MESSAGES.oauth_failed!,
  };
}

/** Remaining free quota note shared by the page header and approval dialog. */
export const QUOTA_NOTE =
  "YouTube quota: each upload (videos.insert) costs 1,600 units. Setting a thumbnail and adding a playlist item cost 50 units each. Google's default daily quota of 10,000 units allows about 6 uploads per day; quota errors are reported in history without retrying.";
