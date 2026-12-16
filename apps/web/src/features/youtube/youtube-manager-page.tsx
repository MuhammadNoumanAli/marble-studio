import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  InlineError,
  cn,
} from "@marble-studio/ui";
import { isActiveYoutubeUploadStatus } from "@marble-studio/shared-types";
import {
  AlertTriangle,
  CheckCircle2,
  Link as LinkIcon,
  ListVideo,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unplug,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { io } from "socket.io-client";
import { API_ORIGIN, api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type { YouTubeAccountRecord, YouTubeUploadRecord } from "@/lib/types";
import { AccountsPanel } from "./accounts-panel";
import { UploadDraftForm } from "./upload-draft-form";
import { UploadHistory } from "./upload-history";
import {
  QUOTA_NOTE,
  approvalBlocker,
  canEditUploadStatus,
  categoryLabel,
  oauthNoticeFromSearch,
  privacyLabel,
  type OAuthNotice,
} from "./youtube-model";

interface UploadUpdatedEvent {
  id: string;
  accountId: string;
  status: YouTubeUploadRecord["status"];
  progress: number;
  youtubeVideoId: string | null;
  errorMessage: string | null;
}

interface UploadProgressEvent {
  id: string;
  accountId: string;
  status: YouTubeUploadRecord["status"];
  progress: number;
}

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="break-words text-xs font-medium sm:text-right">{value}</span>
    </div>
  );
}

export function YoutubeManagerPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [accounts, setAccounts] = useState<YouTubeAccountRecord[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<YouTubeUploadRecord[]>([]);
  const [uploadsLoading, setUploadsLoading] = useState(true);
  const [uploadsError, setUploadsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<OAuthNotice | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [editingUpload, setEditingUpload] = useState<YouTubeUploadRecord | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<YouTubeAccountRecord | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [approveTarget, setApproveTarget] = useState<YouTubeUploadRecord | null>(null);
  const [approving, setApproving] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<YouTubeUploadRecord | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reconcileTarget, setReconcileTarget] = useState<YouTubeUploadRecord | null>(null);
  const [reconcileConfirmed, setReconcileConfirmed] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const callbackHandled = useRef(false);
  const draftSectionRef = useRef<HTMLDivElement>(null);

  const loadAccounts = useCallback(async (): Promise<void> => {
    try {
      const rows = await api.youtube.accounts();
      setAccounts(rows);
      setAccountsError(null);
    } catch (error) {
      setAccountsError(errorMessageOf(error, "Could not load YouTube channels"));
    } finally {
      setAccountsLoading(false);
    }
  }, []);

  const loadUploads = useCallback(async (silent = false): Promise<void> => {
    if (!silent) {
      setUploadsLoading(true);
    }
    try {
      const rows = await api.uploads.list();
      setUploads(rows);
      setUploadsError(null);
    } catch (error) {
      setUploadsError(errorMessageOf(error, "Could not load upload history"));
    } finally {
      if (!silent) {
        setUploadsLoading(false);
      }
    }
  }, []);

  const refreshAll = useCallback((): void => {
    void loadAccounts();
    void loadUploads(true);
  }, [loadAccounts, loadUploads]);

  useEffect(() => {
    void loadAccounts();
    void loadUploads();
  }, [loadAccounts, loadUploads]);

  useEffect(() => {
    if (callbackHandled.current) {
      return;
    }
    if (!searchParams.has("connected") && !searchParams.has("error")) {
      return;
    }
    callbackHandled.current = true;
    const nextNotice = oauthNoticeFromSearch(searchParams);
    if (nextNotice) {
      setNotice(nextNotice);
    }
    void loadAccounts();
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, loadAccounts]);

  useEffect(() => {
    const socket = io(`${API_ORIGIN}/events`, {
      transports: ["websocket"],
      reconnectionDelayMax: 5000,
    });
    let refreshTimer: number | null = null;
    const scheduleRefresh = (): void => {
      if (refreshTimer !== null) {
        return;
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        refreshAll();
      }, 400);
    };
    socket.on("upload.updated", (event: UploadUpdatedEvent) => {
      setUploads((previous) =>
        previous.map((row) =>
          row.id === event.id
            ? {
                ...row,
                status: event.status,
                progress: event.progress,
                youtubeVideoId: event.youtubeVideoId ?? row.youtubeVideoId,
                youtubeUrl: event.youtubeVideoId
                  ? `https://youtu.be/${event.youtubeVideoId}`
                  : row.youtubeUrl,
                errorMessage: event.errorMessage,
              }
            : row,
        ),
      );
      scheduleRefresh();
    });
    socket.on("upload.progress", (event: UploadProgressEvent) => {
      setUploads((previous) =>
        previous.map((row) =>
          row.id === event.id ? { ...row, status: event.status, progress: event.progress } : row,
        ),
      );
    });
    return () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      socket.disconnect();
    };
  }, [refreshAll]);

  const hasActiveUpload = uploads.some((entry) => isActiveYoutubeUploadStatus(entry.status));
  useEffect(() => {
    if (!hasActiveUpload) {
      return;
    }
    const timer = window.setInterval(() => {
      refreshAll();
    }, 2500);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasActiveUpload, refreshAll]);

  useEffect(() => {
    if (!editingUpload) {
      return;
    }
    const current = uploads.find((entry) => entry.id === editingUpload.id);
    if (current && !canEditUploadStatus(current.status)) {
      setEditingUpload(null);
    }
  }, [uploads, editingUpload]);

  const handleConnect = async (): Promise<void> => {
    setConnecting(true);
    try {
      const response = await api.youtube.connect();
      window.location.assign(response.authorizationUrl);
    } catch (error) {
      setConnecting(false);
      setNotice({
        kind: "error",
        text: errorMessageOf(error, "Could not start YouTube authorization"),
      });
    }
  };

  const closeDisconnectDialog = (): void => {
    if (disconnecting) {
      return;
    }
    setDisconnectTarget(null);
    setDialogError(null);
  };

  const confirmDisconnect = async (): Promise<void> => {
    if (!disconnectTarget) {
      return;
    }
    setDisconnecting(true);
    setDialogError(null);
    try {
      const result = await api.youtube.disconnect(disconnectTarget.id);
      setAccounts((previous) =>
        previous.map((entry) => (entry.id === result.account.id ? result.account : entry)),
      );
      setDisconnectTarget(null);
      setNotice({
        kind: "success",
        text: `Disconnected ${result.account.channelTitle}. Stored tokens were cleared and upload history was kept.`,
      });
      refreshAll();
    } catch (error) {
      setDialogError(errorMessageOf(error, "The channel could not be disconnected"));
    } finally {
      setDisconnecting(false);
    }
  };

  const editUpload = (upload: YouTubeUploadRecord): void => {
    setEditingUpload(upload);
    window.requestAnimationFrame(() => {
      draftSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleSaved = (record: YouTubeUploadRecord, wasEditing: boolean): void => {
    setUploads((previous) => {
      const exists = previous.some((entry) => entry.id === record.id);
      return exists
        ? previous.map((entry) => (entry.id === record.id ? record : entry))
        : [record, ...previous];
    });
    setEditingUpload(null);
    setNotice({
      kind: "success",
      text: wasEditing
        ? `Draft "${record.title}" updated.`
        : `Draft "${record.title}" saved. Nothing uploads until you approve it.`,
    });
    void loadUploads(true);
  };

  const closeApproveDialog = (): void => {
    if (approving) {
      return;
    }
    setApproveTarget(null);
    setDialogError(null);
  };

  const confirmApprove = async (): Promise<void> => {
    if (!approveTarget) {
      return;
    }
    setApproving(true);
    setDialogError(null);
    try {
      const record = await api.uploads.approve(approveTarget.id);
      setUploads((previous) => previous.map((entry) => (entry.id === record.id ? record : entry)));
      setApproveTarget(null);
      if (editingUpload?.id === record.id) {
        setEditingUpload(null);
      }
      setNotice({
        kind: "success",
        text: `"${record.title}" approved. The resumable upload to YouTube is starting; follow progress in Upload history.`,
      });
      refreshAll();
    } catch (error) {
      setDialogError(errorMessageOf(error, "The upload could not be approved"));
      refreshAll();
    } finally {
      setApproving(false);
    }
  };

  const closeCancelDialog = (): void => {
    if (cancelling) {
      return;
    }
    setCancelTarget(null);
    setDialogError(null);
  };

  const confirmCancel = async (): Promise<void> => {
    if (!cancelTarget) {
      return;
    }
    setCancelling(true);
    setDialogError(null);
    try {
      const record = await api.uploads.cancel(cancelTarget.id);
      setUploads((previous) => previous.map((entry) => (entry.id === record.id ? record : entry)));
      setCancelTarget(null);
      if (editingUpload?.id === record.id) {
        setEditingUpload(null);
      }
      setNotice({
        kind: "success",
        text: `"${record.title}" cancelled. The record stays in upload history.`,
      });
      refreshAll();
    } catch (error) {
      setDialogError(errorMessageOf(error, "The upload could not be cancelled"));
      refreshAll();
    } finally {
      setCancelling(false);
    }
  };

  const closeReconcileDialog = (): void => {
    if (reconciling) {
      return;
    }
    setReconcileTarget(null);
    setReconcileConfirmed(false);
    setDialogError(null);
  };

  const confirmReconcile = async (): Promise<void> => {
    if (!reconcileTarget || !reconcileConfirmed) {
      return;
    }
    setReconciling(true);
    setDialogError(null);
    try {
      const record = await api.uploads.reconcile(reconcileTarget.id);
      setUploads((previous) => previous.map((entry) => (entry.id === record.id ? record : entry)));
      setReconcileTarget(null);
      setReconcileConfirmed(false);
      setNotice({
        kind: "success",
        text: `"${record.title}" reconciled as not uploaded. Review the draft and approve it again to retry.`,
      });
      refreshAll();
    } catch (error) {
      setDialogError(errorMessageOf(error, "The upload could not be reconciled"));
      refreshAll();
    } finally {
      setReconciling(false);
    }
  };

  const approveDialogBlocker = approveTarget ? approvalBlocker(approveTarget) : null;
  const disconnectActiveCount = disconnectTarget
    ? uploads.filter(
        (entry) =>
          entry.accountId === disconnectTarget.id && isActiveYoutubeUploadStatus(entry.status),
      ).length
    : 0;

  return (
    <div className="space-y-6" data-testid="youtube-page">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">YouTube Manager</h1>
            <Badge variant="default">Phase 10</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Connect a YouTube channel with OAuth 2.0 PKCE and offline access, prepare upload drafts
            with metadata, tags, playlist, privacy, scheduling and an exported thumbnail, then
            explicitly approve each upload. Approved videos upload resumably with live progress,
            retries and history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={refreshAll}
            disabled={accountsLoading || uploadsLoading}
            data-testid="youtube-refresh"
          >
            <RefreshCw
              className={cn("h-4 w-4", (accountsLoading || uploadsLoading) && "animate-spin")}
              aria-hidden="true"
            />
            Refresh
          </Button>
          <Button
            onClick={() => void handleConnect()}
            disabled={connecting}
            data-testid="youtube-connect"
          >
            {connecting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <LinkIcon className="h-4 w-4" aria-hidden="true" />
            )}
            Connect channel
          </Button>
        </div>
      </div>

      {notice ? (
        <Card
          data-testid="youtube-notice"
          role={notice.kind === "error" ? "alert" : "status"}
          className={cn(
            "border",
            notice.kind === "success"
              ? "border-success/40 bg-success/5"
              : notice.kind === "warning"
                ? "border-warning/40 bg-warning/10"
                : "border-destructive/40 bg-destructive/5",
          )}
        >
          <CardContent className="flex items-start justify-between gap-4 p-4">
            <div className="flex min-w-0 items-start gap-3">
              {notice.kind === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <AlertTriangle
                  className={cn(
                    "mt-0.5 h-4 w-4 shrink-0",
                    notice.kind === "warning" ? "text-warning" : "text-destructive",
                  )}
                  aria-hidden="true"
                />
              )}
              <p className="break-words text-sm">{notice.text}</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              Dismiss
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="flex flex-col gap-3 p-4 text-xs text-muted-foreground lg:flex-row lg:items-start lg:justify-between">
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <p>
              <span className="font-medium text-foreground">Approval gate and privacy.</span> New
              drafts default to private. Nothing uploads until you approve it, and every upload is
              resumable with progress, retries and history. OAuth tokens are encrypted server-side
              and never reach the browser.
            </p>
          </div>
          <div className="flex items-start gap-2 lg:max-w-xl">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <p data-testid="youtube-quota-note">{QUOTA_NOTE}</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Connected channels
          </CardTitle>
          <CardDescription>
            OAuth 2.0 with PKCE, state validation and offline access. Access and refresh tokens are
            encrypted with AES-256-GCM on the API server and never appear in responses, logs or the
            browser.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AccountsPanel
            accounts={accounts}
            loading={accountsLoading}
            error={accountsError}
            connecting={connecting}
            onRetry={() => void loadAccounts()}
            onConnect={() => void handleConnect()}
            onDisconnect={(account) => {
              setDialogError(null);
              setDisconnectTarget(account);
            }}
          />
        </CardContent>
      </Card>

      <div ref={draftSectionRef}>
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Upload className="h-4 w-4" aria-hidden="true" />
                {editingUpload ? "Edit upload draft" : "Prepare upload draft"}
              </CardTitle>
              {editingUpload ? (
                <Badge variant="warning">
                  {editingUpload.youtubeVideoId ? "Editing thumbnail & playlist" : "Editing upload"}
                </Badge>
              ) : (
                <Badge variant="outline">Draft</Badge>
              )}
            </div>
            <CardDescription>
              {editingUpload?.youtubeVideoId
                ? "A YouTube video already exists for this upload. Only the thumbnail and playlist can be updated here; approving again retries the remaining steps without creating a duplicate video."
                : "Drafts store metadata, privacy, schedule, playlist and an optional exported thumbnail. The source export is locked while editing. Saving never uploads; only explicit approval starts the upload."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <UploadDraftForm
              key={editingUpload?.id ?? "new-draft"}
              accounts={accounts}
              editing={editingUpload}
              onSaved={handleSaved}
              onCancelEdit={() => setEditingUpload(null)}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ListVideo className="h-4 w-4" aria-hidden="true" />
            Upload history
          </CardTitle>
          <CardDescription>
            Every draft, approval, upload, failure and cancellation is recorded. Revoking or
            disconnecting a channel keeps drafts and history; the upload record will explain what to
            do next.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <UploadHistory
            uploads={uploads}
            loading={uploadsLoading}
            error={uploadsError}
            onReload={() => void loadUploads()}
            onEdit={editUpload}
            onApprove={(upload) => {
              setDialogError(null);
              setApproveTarget(upload);
            }}
            onCancel={(upload) => {
              setDialogError(null);
              setCancelTarget(upload);
            }}
            onReconcile={(upload) => {
              setDialogError(null);
              setReconcileConfirmed(false);
              setReconcileTarget(upload);
            }}
          />
        </CardContent>
      </Card>

      <Dialog
        open={approveTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeApproveDialog();
          }
        }}
        title="Approve & upload to YouTube?"
        description="Nothing is sent to YouTube until you confirm this approval."
        footer={
          <>
            <Button variant="outline" onClick={closeApproveDialog} disabled={approving}>
              Cancel
            </Button>
            <Button
              onClick={() => void confirmApprove()}
              disabled={approving || approveDialogBlocker !== null}
              data-testid="upload-approve-confirm"
            >
              {approving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="h-4 w-4" aria-hidden="true" />
              )}
              Approve &amp; upload
            </Button>
          </>
        }
      >
        {approveTarget ? (
          <div className="space-y-3">
            <div className="space-y-2 rounded-lg border border-border p-3">
              <SummaryRow label="Channel" value={approveTarget.account.channelTitle} />
              <SummaryRow label="Title" value={approveTarget.title} />
              <SummaryRow
                label="Video"
                value={
                  approveTarget.videoExport
                    ? `${approveTarget.videoExport.projectName} — ${approveTarget.videoExport.raceName} (${formatBytes(approveTarget.videoExport.bytes)}, ${approveTarget.videoExport.durationSec.toFixed(1)}s)`
                    : "Source export missing"
                }
              />
              <SummaryRow label="Privacy" value={privacyLabel(approveTarget.privacyStatus)} />
              <SummaryRow
                label="Schedule"
                value={
                  approveTarget.publishAt
                    ? formatDate(approveTarget.publishAt)
                    : "Publish after processing"
                }
              />
              <SummaryRow label="Category" value={categoryLabel(approveTarget.categoryId)} />
              <SummaryRow label="Playlist" value={approveTarget.playlistId ?? "None"} />
              <SummaryRow label="Thumbnail" value={approveTarget.thumbnail?.name ?? "None"} />
              <SummaryRow
                label="Tags"
                value={approveTarget.tags.length > 0 ? approveTarget.tags.join(", ") : "None"}
              />
            </div>
            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p>{QUOTA_NOTE}</p>
            </div>
            <p className="text-xs text-muted-foreground">
              Confirming starts a resumable upload with this metadata, thumbnail and playlist. You
              can cancel while the upload is in progress; the record stays in history either way.
            </p>
            {approveDialogBlocker ? <InlineError>{approveDialogBlocker}</InlineError> : null}
            {dialogError ? <InlineError>{dialogError}</InlineError> : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeCancelDialog();
          }
        }}
        title={cancelTarget?.status === "DRAFT" ? "Cancel upload draft?" : "Cancel upload?"}
        description="The record stays in upload history with status CANCELLED."
        footer={
          <>
            <Button variant="outline" onClick={closeCancelDialog} disabled={cancelling}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmCancel()}
              disabled={cancelling}
              data-testid="upload-cancel-confirm"
            >
              {cancelling ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              {cancelTarget?.status === "DRAFT" ? "Cancel draft" : "Cancel upload"}
            </Button>
          </>
        }
      >
        {cancelTarget ? (
          <div className="space-y-3 text-sm">
            <div className="space-y-2 rounded-lg border border-border p-3">
              <SummaryRow label="Title" value={cancelTarget.title} />
              <SummaryRow label="Channel" value={cancelTarget.account.channelTitle} />
              <SummaryRow
                label="Status"
                value={cancelTarget.status === "DRAFT" ? "Draft" : cancelTarget.status}
              />
            </div>
            {cancelTarget.status === "DRAFT" ? (
              <p className="text-xs text-muted-foreground">
                This draft was never uploaded. Cancelling only marks the local record as cancelled.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Any active upload is aborted at the next checkpoint and cannot be resumed from this
                record. A new approval can be started later if needed.
              </p>
            )}
            {dialogError ? <InlineError>{dialogError}</InlineError> : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={reconcileTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeReconcileDialog();
          }
        }}
        title="Reconcile upload manually?"
        description="Only continue after you checked YouTube Studio and confirmed that no video was created or kept for this upload."
        footer={
          <>
            <Button variant="outline" onClick={closeReconcileDialog} disabled={reconciling}>
              Cancel
            </Button>
            <Button
              onClick={() => void confirmReconcile()}
              disabled={reconciling || !reconcileConfirmed}
              data-testid="upload-reconcile-confirm"
            >
              {reconciling ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="h-4 w-4" aria-hidden="true" />
              )}
              Mark as not uploaded
            </Button>
          </>
        }
      >
        {reconcileTarget ? (
          <div className="space-y-3 text-sm">
            <div className="space-y-2 rounded-lg border border-border p-3">
              <SummaryRow label="Title" value={reconcileTarget.title} />
              <SummaryRow label="Channel" value={reconcileTarget.account.channelTitle} />
              <SummaryRow label="Status" value="Reconciliation required" />
            </div>
            <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Marble Studio could not determine whether YouTube kept a video for this upload. If a
                video exists in YouTube Studio, do not retry here: duplicate videos would be
                created. Marking it as not uploaded only unlocks editing and a fresh approval.
              </span>
            </p>
            <label className="flex items-start gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0"
                checked={reconcileConfirmed}
                onChange={(event) => setReconcileConfirmed(event.target.checked)}
                disabled={reconciling}
                data-testid="upload-reconcile-confirm-checkbox"
              />
              <span>
                I checked YouTube Studio and confirmed that no video was created or kept for this
                upload.
              </span>
            </label>
            {dialogError ? <InlineError>{dialogError}</InlineError> : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={disconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeDisconnectDialog();
          }
        }}
        title="Disconnect YouTube channel?"
        description="This revokes access at Google where possible, clears stored tokens, cancels active uploads and keeps drafts and history."
        footer={
          <>
            <Button variant="outline" onClick={closeDisconnectDialog} disabled={disconnecting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDisconnect()}
              disabled={disconnecting}
              data-testid="youtube-disconnect-confirm"
            >
              {disconnecting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Unplug className="h-4 w-4" aria-hidden="true" />
              )}
              Disconnect channel
            </Button>
          </>
        }
      >
        {disconnectTarget ? (
          <div className="space-y-3 text-sm">
            <div className="space-y-2 rounded-lg border border-border p-3">
              <SummaryRow label="Channel" value={disconnectTarget.channelTitle} />
              <SummaryRow label="Channel ID" value={disconnectTarget.channelId} />
            </div>
            {disconnectActiveCount > 0 ? (
              <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {disconnectActiveCount} active upload
                  {disconnectActiveCount === 1 ? "" : "s"} will be cancelled immediately.
                </span>
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Upload history is retained. Reconnecting the same channel later restores the same
              account record; drafts that were waiting for re-authorization can then be approved
              again.
            </p>
            {dialogError ? <InlineError>{dialogError}</InlineError> : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
