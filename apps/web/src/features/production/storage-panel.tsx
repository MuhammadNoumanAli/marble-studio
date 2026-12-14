import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  InlineError,
  Skeleton,
  buttonVariants,
} from "@marble-studio/ui";
import { Download, HardDrive, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { API_ORIGIN, api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type { VideoExportRecord } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";

/** Warn once stored exports exceed 15 GB (docs/08 §8.10 storage guardrail). */
export const EXPORT_STORAGE_WARN_BYTES = 15 * 1024 * 1024 * 1024;

export interface StoragePanelProps {
  projectId: string;
  reloadSignal?: number;
}

export function StoragePanel({ projectId, reloadSignal = 0 }: StoragePanelProps) {
  const exportsQuery = useApiQuery(() => api.exports.list(projectId), [projectId, reloadSignal]);
  const [pendingDelete, setPendingDelete] = useState<VideoExportRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const data = exportsQuery.data;
  const items = data?.exports ?? [];
  const totals = data?.totals ?? { count: 0, bytes: 0 };
  const overWarning = totals.bytes > EXPORT_STORAGE_WARN_BYTES;

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.exports.remove(pendingDelete.id);
      setPendingDelete(null);
      exportsQuery.reload();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "The export could not be deleted");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card data-testid="storage-panel">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <HardDrive className="h-4 w-4" aria-hidden="true" />
              Export storage
            </CardTitle>
            <CardDescription>
              Validated MP4 exports for this project with checksums. Deleting an export removes its
              record and file but keeps the render job log.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="text-xs tabular-nums text-muted-foreground"
              data-testid="exports-total-bytes"
            >
              {totals.count} export{totals.count === 1 ? "" : "s"} · {formatBytes(totals.bytes)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={exportsQuery.reload}
              disabled={exportsQuery.loading}
              aria-label="Refresh exports"
            >
              <RefreshCw
                className={exportsQuery.loading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                aria-hidden="true"
              />
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {exportsQuery.error ? <InlineError>{exportsQuery.error}</InlineError> : null}
        {overWarning ? (
          <p
            className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
            data-testid="exports-storage-warning"
          >
            Stored exports exceed 15 GB for this project. Consider deleting older exports to keep
            disk space available for renders.
          </p>
        ) : null}
        {deleteError ? <InlineError>{deleteError}</InlineError> : null}

        {exportsQuery.loading && !data ? (
          <Skeleton className="h-24 w-full" />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="exports-empty">
            No exports yet. Completed render jobs appear here with their size and checksum.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-secondary/50 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Race</th>
                  <th className="px-3 py-2 font-medium">Video</th>
                  <th className="px-3 py-2 font-medium">Duration</th>
                  <th className="px-3 py-2 font-medium">Size</th>
                  <th className="px-3 py-2 font-medium">Checksum</th>
                  <th className="px-3 py-2 font-medium">Created</th>
                  <th className="px-3 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id}
                    className="border-t border-border/60"
                    data-testid={`export-row-${item.id}`}
                  >
                    <td className="px-3 py-2">
                      <span className="font-medium">{item.raceName}</span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {item.projectName}
                      </span>
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {item.width}×{item.height} @ {item.fps} fps
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {item.format.toUpperCase()} · {item.relativePath.split("/").pop()}
                      </span>
                    </td>
                    <td className="px-3 py-2 tabular-nums">{item.durationSec.toFixed(2)} s</td>
                    <td className="px-3 py-2 tabular-nums">{formatBytes(item.bytes)}</td>
                    <td className="px-3 py-2">
                      <code
                        className="font-mono text-[11px] text-muted-foreground"
                        title={item.checksum}
                      >
                        {item.checksum.slice(0, 12)}…
                      </code>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {formatDate(item.createdAt)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <a
                          className={buttonVariants({ variant: "outline", size: "sm" })}
                          href={`${API_ORIGIN}${item.downloadUrl}`}
                          data-testid={`export-download-${item.id}`}
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Download
                        </a>
                        <Button
                          variant="ghost"
                          size="sm"
                          data-testid={`export-delete-${item.id}`}
                          onClick={() => {
                            setDeleteError(null);
                            setPendingDelete(item);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {items.length === 0 && !exportsQuery.loading && !exportsQuery.error ? (
          <EmptyState
            icon={<HardDrive className="h-5 w-5" aria-hidden="true" />}
            title="Storage is empty"
            description="Queue a render above; every validated export is listed here with its checksum and download link."
          />
        ) : null}
      </CardContent>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setPendingDelete(null);
          }
        }}
        title="Delete export?"
        description={
          pendingDelete
            ? `${pendingDelete.raceName} — ${pendingDelete.width}×${pendingDelete.height}, ${formatBytes(
                pendingDelete.bytes,
              )}. The MP4 file and its record are removed; the render job and logs stay.`
            : undefined
        }
        footer={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
            >
              Keep export
            </Button>
            <Button
              variant="destructive"
              size="sm"
              data-testid="export-confirm-delete"
              onClick={() => void confirmDelete()}
              disabled={deleting}
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Delete export
            </Button>
          </>
        }
      >
        {deleteError ? <InlineError>{deleteError}</InlineError> : null}
      </Dialog>
    </Card>
  );
}
