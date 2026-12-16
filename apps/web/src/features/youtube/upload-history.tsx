import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Skeleton,
  buttonVariants,
  cn,
} from "@marble-studio/ui";
import { isActiveYoutubeUploadStatus } from "@marble-studio/shared-types";
import { AlertTriangle, Ban, ExternalLink, ListVideo, Pencil, Upload, Wrench } from "lucide-react";
import { API_ORIGIN } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type { YouTubeUploadRecord } from "@/lib/types";
import { ErrorBanner } from "../shared/error-banner";
import {
  accountStatusLabel,
  approvalBlocker,
  canApproveStatus,
  canEditUploadStatus,
  canReconcileStatus,
  categoryLabel,
  isCancellableStatus,
  privacyLabel,
  privacyVariant,
  uploadStageText,
  uploadStatusLabel,
  uploadStatusVariant,
} from "./youtube-model";

interface UploadHistoryProps {
  uploads: YouTubeUploadRecord[];
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onEdit: (upload: YouTubeUploadRecord) => void;
  onApprove: (upload: YouTubeUploadRecord) => void;
  onCancel: (upload: YouTubeUploadRecord) => void;
  onReconcile: (upload: YouTubeUploadRecord) => void;
}

function resolveApiUrl(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  return `${API_ORIGIN}${url.startsWith("/") ? "" : "/"}${url}`;
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="break-words text-xs text-foreground">{value}</p>
    </div>
  );
}

function uploadVideoText(upload: YouTubeUploadRecord): string {
  const video = upload.videoExport;
  if (!video) {
    return "Source export missing";
  }
  return `${video.projectName} — ${video.raceName} · ${formatBytes(video.bytes)} · ${video.durationSec.toFixed(1)}s · ${video.width}×${video.height} @ ${video.fps} fps`;
}

export function UploadHistory({
  uploads,
  loading,
  error,
  onReload,
  onEdit,
  onApprove,
  onCancel,
  onReconcile,
}: UploadHistoryProps) {
  return (
    <div className="space-y-3">
      {error ? (
        <ErrorBanner title="Could not load upload history" message={error} onRetry={onReload} />
      ) : null}
      {loading && uploads.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : null}
      {!loading && !error && uploads.length === 0 ? (
        <EmptyState
          icon={<ListVideo className="h-8 w-8" aria-hidden="true" />}
          title="No upload drafts yet"
          description="Prepare a draft above, review its metadata, then approve it explicitly to start the upload to YouTube."
        />
      ) : null}
      {uploads.map((upload) => {
        const blocker = approvalBlocker(upload);
        const showBlocker = canApproveStatus(upload.status) && blocker !== null;
        const previewUrl = resolveApiUrl(upload.thumbnail?.exportUrl);
        const description = upload.description.trim();
        return (
          <Card key={upload.id} data-testid={`upload-row-${upload.id}`}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words text-sm font-semibold">{upload.title}</h3>
                    <Badge
                      variant={uploadStatusVariant(upload.status)}
                      data-testid={`upload-status-${upload.id}`}
                    >
                      {uploadStatusLabel(upload.status)}
                    </Badge>
                    <Badge variant={privacyVariant(upload.privacyStatus)}>
                      {privacyLabel(upload.privacyStatus)}
                    </Badge>
                    {upload.account.status !== "CONNECTED" ? (
                      <Badge variant="warning">{accountStatusLabel(upload.account.status)}</Badge>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    ID {upload.id} · Created {formatDate(upload.createdAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canEditUploadStatus(upload.status) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onEdit(upload)}
                      data-testid={`upload-edit-${upload.id}`}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </Button>
                  ) : null}
                  {canApproveStatus(upload.status) ? (
                    <Button
                      size="sm"
                      onClick={() => onApprove(upload)}
                      disabled={blocker !== null}
                      title={blocker ?? "Review and approve this upload"}
                      data-testid={`upload-approve-${upload.id}`}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      {upload.status === "FAILED" ? "Retry upload" : "Approve & upload"}
                    </Button>
                  ) : null}
                  {canReconcileStatus(upload.status) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onReconcile(upload)}
                      data-testid={`upload-reconcile-${upload.id}`}
                    >
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                      Reconcile manually
                    </Button>
                  ) : null}
                  {isCancellableStatus(upload.status) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onCancel(upload)}
                      data-testid={`upload-cancel-${upload.id}`}
                    >
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      {upload.status === "DRAFT" ? "Cancel draft" : "Cancel upload"}
                    </Button>
                  ) : null}
                  {upload.youtubeUrl ? (
                    <a
                      href={upload.youtubeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                      data-testid={`upload-youtube-link-${upload.id}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Watch on YouTube
                    </a>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-start gap-4">
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={`${upload.thumbnail?.name ?? "Upload"} thumbnail`}
                    className="h-16 w-28 shrink-0 rounded-md border border-border object-cover"
                  />
                ) : null}
                <div className="grid min-w-0 flex-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2 xl:grid-cols-3">
                  <Meta label="Channel" value={upload.account.channelTitle} />
                  <Meta label="Video" value={uploadVideoText(upload)} />
                  <Meta label="Category" value={categoryLabel(upload.categoryId)} />
                  <Meta label="Playlist" value={upload.playlistId ?? "None"} />
                  <Meta
                    label="Schedule"
                    value={upload.publishAt ? formatDate(upload.publishAt) : "None"}
                  />
                  <Meta
                    label="Tags"
                    value={upload.tags.length > 0 ? upload.tags.join(", ") : "None"}
                  />
                  <Meta label="Thumbnail" value={upload.thumbnail?.name ?? "None"} />
                  {upload.approvedAt ? (
                    <Meta label="Approved" value={formatDate(upload.approvedAt)} />
                  ) : null}
                  {upload.uploadedAt ? (
                    <Meta label="Uploaded" value={formatDate(upload.uploadedAt)} />
                  ) : null}
                </div>
              </div>

              {description ? (
                <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                  {description}
                </p>
              ) : null}

              {isActiveYoutubeUploadStatus(upload.status) ? (
                <div className="space-y-1.5" data-testid={`upload-progress-${upload.id}`}>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">
                      {uploadStageText(upload.status, upload.progress)}
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">{upload.progress}%</span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={upload.progress}
                    aria-label={`Upload progress for ${upload.title}`}
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, upload.progress))}%` }}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {uploadStageText(upload.status, upload.progress)}
                </p>
              )}

              {upload.errorMessage ? (
                <div
                  data-testid={`upload-error-${upload.id}`}
                  className={cn(
                    "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
                    upload.status === "FAILED"
                      ? "border-destructive/40 bg-destructive/5 text-destructive"
                      : "border-warning/40 bg-warning/10 text-warning",
                  )}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-words">{upload.errorMessage}</span>
                </div>
              ) : null}

              {upload.youtubeVideoId && canEditUploadStatus(upload.status) ? (
                <p
                  data-testid={`upload-video-locked-${upload.id}`}
                  className="flex items-start gap-2 text-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    YouTube video {upload.youtubeVideoId} already exists. Edit only the thumbnail or
                    playlist; approving again retries the remaining steps without creating a
                    duplicate video.
                  </span>
                </p>
              ) : null}

              {showBlocker ? (
                <p
                  data-testid={`upload-blocker-${upload.id}`}
                  className="flex items-start gap-2 text-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{blocker}</span>
                </p>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
