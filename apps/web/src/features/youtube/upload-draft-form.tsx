import { Button, InlineError, Input, Textarea, buttonVariants, cn } from "@marble-studio/ui";
import {
  YOUTUBE_DESCRIPTION_MAX_LENGTH,
  YOUTUBE_MAX_TAG_CHARS,
  YOUTUBE_MAX_TAGS,
  YOUTUBE_TAG_MAX_LENGTH,
  YOUTUBE_THUMBNAIL_MAX_BYTES,
  YOUTUBE_TITLE_MAX_LENGTH,
  YOUTUBE_CATEGORIES,
  type YoutubePrivacyStatus,
} from "@marble-studio/shared-types";
import { AlertTriangle, FileVideo, Image as ImageIcon, Loader2, Save } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { API_ORIGIN, api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import type {
  ThumbnailRecord,
  VideoExportList,
  YouTubeAccountRecord,
  YouTubeUploadRecord,
} from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import {
  VIDEO_ALREADY_EXISTS_NOTE,
  formatTagsInput,
  parseTagsInput,
  toDateTimeLocalValue,
  validateDraftForm,
  validatePlaylistId,
  type DraftFormErrors,
} from "./youtube-model";

interface UploadDraftFormProps {
  accounts: YouTubeAccountRecord[];
  editing: YouTubeUploadRecord | null;
  onSaved: (record: YouTubeUploadRecord, wasEditing: boolean) => void;
  onCancelEdit: () => void;
}

function FieldError({ message }: { message?: string | null }) {
  if (!message) {
    return null;
  }
  return <p className="text-xs text-destructive">{message}</p>;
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

const selectClassName =
  "h-9 w-full rounded-lg border border-border bg-transparent px-3 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-50";

export function UploadDraftForm({
  accounts,
  editing,
  onSaved,
  onCancelEdit,
}: UploadDraftFormProps) {
  const [accountId, setAccountId] = useState(editing?.accountId ?? "");
  const [exportId, setExportId] = useState(editing?.videoExportId ?? "");
  const [thumbnailId, setThumbnailId] = useState(editing?.thumbnailId ?? "");
  const [title, setTitle] = useState(editing?.title ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [tagsInput, setTagsInput] = useState(editing ? formatTagsInput(editing.tags) : "");
  const [categoryId, setCategoryId] = useState<string>(editing?.categoryId ?? "24");
  const [playlistId, setPlaylistId] = useState(editing?.playlistId ?? "");
  const [privacyStatus, setPrivacyStatus] = useState<YoutubePrivacyStatus>(
    editing?.privacyStatus ?? "private",
  );
  const [publishAtLocal, setPublishAtLocal] = useState(
    editing ? toDateTimeLocalValue(editing.publishAt) : "",
  );
  const [errors, setErrors] = useState<DraftFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [projectThumbnails, setProjectThumbnails] = useState<ThumbnailRecord[]>([]);
  const [thumbnailsLoading, setThumbnailsLoading] = useState(false);
  const [thumbnailsError, setThumbnailsError] = useState<string | null>(null);
  const videoExists = Boolean(editing?.youtubeVideoId);

  const exportsQuery = useApiQuery<VideoExportList | null>(
    () => (editing ? Promise.resolve(null) : api.exports.list()),
    [editing?.id],
  );
  const exports = exportsQuery.data?.exports ?? [];
  const selectedExport = editing ? null : (exports.find((entry) => entry.id === exportId) ?? null);
  const projectId = editing
    ? (editing.videoExport?.projectId ?? "")
    : (selectedExport?.projectId ?? "");

  useEffect(() => {
    if (editing) {
      return;
    }
    const current = accounts.find((entry) => entry.id === accountId);
    if (accountId && current && current.status !== "REVOKED") {
      return;
    }
    const preferred =
      accounts.find((entry) => entry.status === "CONNECTED") ??
      accounts.find((entry) => entry.status !== "REVOKED");
    setAccountId(preferred?.id ?? "");
  }, [accounts, accountId, editing]);

  useEffect(() => {
    let active = true;
    setProjectThumbnails([]);
    setThumbnailsError(null);
    if (!projectId) {
      setThumbnailsLoading(false);
      return () => {
        active = false;
      };
    }
    setThumbnailsLoading(true);
    api.thumbnails
      .list(projectId)
      .then((rows) => {
        if (active) {
          setProjectThumbnails(rows);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setProjectThumbnails([]);
          setThumbnailsError(
            error instanceof Error ? error.message : "Could not load exported thumbnails",
          );
        }
      })
      .finally(() => {
        if (active) {
          setThumbnailsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [projectId]);

  const eligibleThumbnails = useMemo(
    () =>
      projectThumbnails.filter(
        (thumb) =>
          Boolean(thumb.exportUrl) &&
          (thumb.exportFormat === "png" ||
            thumb.exportFormat === "jpeg" ||
            thumb.exportFormat === "jpg") &&
          (thumb.exportBytes === null || thumb.exportBytes <= YOUTUBE_THUMBNAIL_MAX_BYTES),
      ),
    [projectThumbnails],
  );
  const editingThumbnail = editing?.thumbnail ?? null;
  const editingThumbnailId = editingThumbnail?.id ?? null;
  const fallbackThumbnail =
    editingThumbnail &&
    editingThumbnailId === thumbnailId &&
    !eligibleThumbnails.some((thumb) => thumb.id === editingThumbnailId)
      ? editingThumbnail
      : null;
  const selectedThumbnailOption =
    eligibleThumbnails.find((thumb) => thumb.id === thumbnailId) ?? fallbackThumbnail;
  const previewUrl = resolveApiUrl(selectedThumbnailOption?.exportUrl);

  const selectedAccount = accounts.find((entry) => entry.id === accountId) ?? null;
  const parsedTags = useMemo(() => parseTagsInput(tagsInput), [tagsInput]);
  const totalTagChars = parsedTags.tags.reduce((sum, tag) => sum + tag.length, 0);

  const clearFieldError = (field: keyof DraftFormErrors): void => {
    setErrors((previous) =>
      previous[field] === undefined ? previous : { ...previous, [field]: undefined },
    );
  };

  const submit = async (): Promise<void> => {
    if (editing && videoExists) {
      const playlistValidation = validatePlaylistId(playlistId);
      setErrors(playlistValidation.error ? { playlistId: playlistValidation.error } : {});
      if (playlistValidation.error) {
        return;
      }
      setSaving(true);
      setSubmitError(null);
      try {
        const record = await api.uploads.update(editing.id, {
          thumbnailId: thumbnailId || null,
          playlistId: playlistValidation.value,
        });
        onSaved(record, true);
      } catch (error) {
        setSubmitError(
          error instanceof Error ? error.message : "The upload draft could not be saved",
        );
      } finally {
        setSaving(false);
      }
      return;
    }
    const validation = validateDraftForm({
      accountId,
      videoExportId: exportId,
      thumbnailId,
      title,
      description,
      tagsInput,
      categoryId,
      playlistId,
      privacyStatus,
      publishAtLocal,
    });
    const nextErrors: DraftFormErrors = { ...validation.errors };
    const chosenAccount = accounts.find((entry) => entry.id === accountId);
    if (!nextErrors.accountId && chosenAccount?.status === "REVOKED") {
      nextErrors.accountId =
        "This channel is disconnected. Reconnect it or choose another channel.";
    }
    if (!nextErrors.accountId && !chosenAccount) {
      nextErrors.accountId = "Choose a connected YouTube channel";
    }
    setErrors(nextErrors);
    if (Object.values(nextErrors).some((message) => message !== undefined) || !validation.value) {
      return;
    }
    const value = validation.value;
    setSaving(true);
    setSubmitError(null);
    try {
      if (editing) {
        const record = await api.uploads.update(editing.id, {
          accountId: value.accountId,
          thumbnailId: value.thumbnailId,
          title: value.title,
          description: value.description,
          tags: value.tags,
          categoryId: value.categoryId,
          playlistId: value.playlistId,
          privacyStatus: value.privacyStatus,
          publishAt: value.publishAt,
        });
        onSaved(record, true);
      } else {
        const record = await api.uploads.create(value);
        onSaved(record, false);
        setTitle("");
        setDescription("");
        setTagsInput("");
        setPlaylistId("");
        setPublishAtLocal("");
        setThumbnailId("");
        setErrors({});
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "The upload draft could not be saved",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submit();
  };

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate data-testid="upload-draft-form">
      {editing && videoExists ? (
        <div
          data-testid="upload-video-locked-note"
          className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <p>{VIDEO_ALREADY_EXISTS_NOTE}</p>
        </div>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">YouTube channel</span>
          <select
            data-testid="upload-account-select"
            value={accountId}
            onChange={(event) => {
              setAccountId(event.target.value);
              clearFieldError("accountId");
            }}
            disabled={accounts.length === 0 || videoExists}
            className={selectClassName}
          >
            <option value="">
              {accounts.length === 0 ? "No channels connected" : "Select a channel…"}
            </option>
            {accounts.map((account) => (
              <option
                key={account.id}
                value={account.id}
                disabled={account.status === "REVOKED" && account.id !== editing?.accountId}
              >
                {account.channelTitle}
                {account.status === "REAUTH_REQUIRED"
                  ? " — reconnect required"
                  : account.status === "REVOKED"
                    ? " — disconnected"
                    : ""}
              </option>
            ))}
          </select>
          {selectedAccount?.status === "REAUTH_REQUIRED" ? (
            <p className="text-xs text-warning">
              This channel needs reconnecting. You can save drafts, but reconnect before approving
              uploads.
            </p>
          ) : null}
          {selectedAccount?.status === "REVOKED" ? (
            <p className="text-xs text-destructive">
              This channel is disconnected. Choose another channel or reconnect it first.
            </p>
          ) : null}
          {accounts.length === 0 ? (
            <p className="text-xs text-muted-foreground">Connect a YouTube channel first.</p>
          ) : null}
          <FieldError message={errors.accountId} />
        </label>

        <div className="block space-y-1 text-xs">
          <span className="text-muted-foreground">Video export</span>
          {editing ? (
            <div
              className="space-y-1 rounded-lg border border-border bg-background/30 px-3 py-2 text-sm"
              data-testid="upload-export-locked"
            >
              {editing.videoExport ? (
                <>
                  <p className="flex items-center gap-2 font-medium">
                    <FileVideo className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {editing.videoExport.projectName} — {editing.videoExport.raceName}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatBytes(editing.videoExport.bytes)} ·{" "}
                    {editing.videoExport.durationSec.toFixed(1)}s · {editing.videoExport.width}×
                    {editing.videoExport.height} @ {editing.videoExport.fps} fps · export locked
                    while editing
                  </p>
                </>
              ) : (
                <p className="text-xs text-destructive">
                  The source video export no longer exists. You can still edit metadata or cancel
                  this draft.
                </p>
              )}
            </div>
          ) : (
            <select
              data-testid="upload-export-select"
              value={exportId}
              onChange={(event) => {
                setExportId(event.target.value);
                setThumbnailId("");
                clearFieldError("videoExportId");
              }}
              disabled={exportsQuery.loading}
              className={selectClassName}
            >
              <option value="">
                {exportsQuery.loading ? "Loading video exports…" : "Select a video export…"}
              </option>
              {exports.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.projectName} — {entry.raceName} · {formatBytes(entry.bytes)} ·{" "}
                  {entry.durationSec.toFixed(1)}s · {entry.width}×{entry.height} @ {entry.fps} fps
                </option>
              ))}
            </select>
          )}
          {!editing && exportsQuery.error ? (
            <div className="space-y-1">
              <ErrorBanner
                title="Could not load video exports"
                message={exportsQuery.error}
                onRetry={exportsQuery.reload}
              />
            </div>
          ) : null}
          {!editing && !exportsQuery.loading && !exportsQuery.error && exports.length === 0 ? (
            <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              No validated MP4 exports yet. Render a race in Video Production first.
              <Link
                to="/projects"
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 px-2")}
              >
                Go to projects
              </Link>
            </p>
          ) : null}
          <FieldError message={errors.videoExportId} />
        </div>
      </div>

      <div className="space-y-1 text-xs">
        <span className="text-muted-foreground">Thumbnail (optional)</span>
        <select
          data-testid="upload-thumbnail-select"
          value={thumbnailId}
          onChange={(event) => setThumbnailId(event.target.value)}
          disabled={!projectId || thumbnailsLoading}
          className={selectClassName}
        >
          <option value="">{thumbnailsLoading ? "Loading thumbnails…" : "No thumbnail"}</option>
          {eligibleThumbnails.map((thumb) => (
            <option key={thumb.id} value={thumb.id}>
              {thumb.name}
              {thumb.exportBytes !== null ? ` · ${formatBytes(thumb.exportBytes)}` : ""}
            </option>
          ))}
          {fallbackThumbnail ? (
            <option value={fallbackThumbnail.id}>{fallbackThumbnail.name}</option>
          ) : null}
        </select>
        {!projectId ? (
          <p className="text-[11px] text-muted-foreground">
            Select a video export to load exported thumbnails from its project.
          </p>
        ) : thumbnailsError ? (
          <FieldError message={`Could not load thumbnails: ${thumbnailsError}`} />
        ) : thumbnailsLoading ? (
          <p className="text-[11px] text-muted-foreground">Loading exported thumbnails…</p>
        ) : eligibleThumbnails.length === 0 && !fallbackThumbnail ? (
          <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            No exported PNG/JPEG thumbnails under 2 MB for this project.
            <Link
              to={`/projects/${projectId}/thumbnails`}
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 px-2")}
            >
              <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Open Thumbnail Studio
            </Link>
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            Only exported PNG/JPEG thumbnails up to 2 MB are listed.
            <Link
              to={`/projects/${projectId}/thumbnails`}
              className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-7 px-2")}
            >
              Thumbnail Studio
            </Link>
          </p>
        )}
        {previewUrl ? (
          <img
            src={previewUrl}
            alt="Selected thumbnail preview"
            data-testid="upload-thumbnail-preview"
            className="mt-2 h-24 w-auto rounded-md border border-border object-cover"
          />
        ) : null}
      </div>

      <label className="block space-y-1 text-xs">
        <span className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Title</span>
          <span
            className={cn(
              "tabular-nums",
              title.length > YOUTUBE_TITLE_MAX_LENGTH
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {title.length}/{YOUTUBE_TITLE_MAX_LENGTH}
          </span>
        </span>
        <Input
          data-testid="upload-title"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            clearFieldError("title");
          }}
          placeholder="Race title shown on YouTube"
          aria-invalid={Boolean(errors.title)}
          disabled={videoExists}
        />
        <FieldError message={errors.title} />
      </label>

      <label className="block space-y-1 text-xs">
        <span className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Description</span>
          <span
            className={cn(
              "tabular-nums",
              description.length > YOUTUBE_DESCRIPTION_MAX_LENGTH
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {description.length}/{YOUTUBE_DESCRIPTION_MAX_LENGTH}
          </span>
        </span>
        <Textarea
          data-testid="upload-description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
            clearFieldError("description");
          }}
          placeholder="Video description"
          className="min-h-28"
          aria-invalid={Boolean(errors.description)}
          disabled={videoExists}
        />
        <FieldError message={errors.description} />
      </label>

      <label className="block space-y-1 text-xs">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">Tags</span>
          <span
            className={cn(
              "tabular-nums",
              errors.tags || parsedTags.error ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {parsedTags.tags.length}/{YOUTUBE_MAX_TAGS} tags · {totalTagChars}/
            {YOUTUBE_MAX_TAG_CHARS} characters
          </span>
        </span>
        <Input
          data-testid="upload-tags"
          value={tagsInput}
          onChange={(event) => {
            setTagsInput(event.target.value);
            clearFieldError("tags");
          }}
          placeholder="marble race, physics, 4k"
          aria-invalid={Boolean(errors.tags ?? parsedTags.error)}
          disabled={videoExists}
        />
        <p className="text-[11px] text-muted-foreground">
          Comma-separated. Up to {YOUTUBE_MAX_TAGS} tags, {YOUTUBE_TAG_MAX_LENGTH} characters each
          and {YOUTUBE_MAX_TAG_CHARS} characters total.
        </p>
        <FieldError message={errors.tags ?? parsedTags.error} />
      </label>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">Category</span>
          <select
            data-testid="upload-category-select"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              clearFieldError("categoryId");
            }}
            className={selectClassName}
            disabled={videoExists}
          >
            {YOUTUBE_CATEGORIES.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name} ({category.id})
              </option>
            ))}
          </select>
          <FieldError message={errors.categoryId} />
        </label>

        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">Playlist ID (optional)</span>
          <Input
            data-testid="upload-playlist"
            value={playlistId}
            onChange={(event) => {
              setPlaylistId(event.target.value);
              clearFieldError("playlistId");
            }}
            placeholder="PLxxxxxxxx"
            aria-invalid={Boolean(errors.playlistId)}
          />
          <p className="text-[11px] text-muted-foreground">
            Letters, digits, underscores and hyphens; the video is added after upload.
          </p>
          <FieldError message={errors.playlistId} />
        </label>

        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">Privacy</span>
          <select
            data-testid="upload-privacy-select"
            value={privacyStatus}
            onChange={(event) => {
              const next = event.target.value as YoutubePrivacyStatus;
              setPrivacyStatus(next);
              if (next !== "private") {
                setPublishAtLocal("");
                clearFieldError("publishAt");
              }
            }}
            className={selectClassName}
            disabled={videoExists}
          >
            <option value="private">Private (default)</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
          </select>
          <p className="text-[11px] text-muted-foreground">
            New drafts default to private. Scheduled uploads must stay private.
          </p>
        </label>
      </div>

      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">Scheduled publish time (optional)</span>
        <Input
          type="datetime-local"
          data-testid="upload-publish-at"
          value={publishAtLocal}
          onChange={(event) => {
            setPublishAtLocal(event.target.value);
            clearFieldError("publishAt");
          }}
          disabled={privacyStatus !== "private" || videoExists}
          className="max-w-sm"
          aria-invalid={Boolean(errors.publishAt)}
        />
        <p className="text-[11px] text-muted-foreground">
          {privacyStatus !== "private"
            ? "Set privacy to Private to schedule a publish time."
            : "Shown in your local timezone. The video stays private until YouTube publishes it at this time."}
        </p>
        <FieldError message={errors.publishAt} />
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={saving || accounts.length === 0}
          data-testid="upload-save-draft"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Save className="h-4 w-4" aria-hidden="true" />
          )}
          {editing ? "Save draft changes" : "Save draft"}
        </Button>
        {editing ? (
          <Button
            variant="outline"
            onClick={onCancelEdit}
            disabled={saving}
            data-testid="upload-cancel-edit"
          >
            Cancel edit
          </Button>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Saving stores a draft only. Uploads start after you click Approve &amp; upload and
          confirm.
        </p>
      </div>
      {submitError ? <InlineError>{submitError}</InlineError> : null}
    </form>
  );
}
