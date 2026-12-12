import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@marble-studio/ui";
import { FolderKanban, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { projectStatusVariant } from "@/lib/status";
import type { ProjectSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { CreateProjectDialog, DeleteProjectDialog, RenameProjectDialog } from "./project-dialogs";

export function ProjectsPage() {
  const query = useApiQuery(() => api.projects.list(), []);
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Organize races, tracks, cameras and renders per production.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          New project
        </Button>
      </div>

      {query.error ? <ErrorBanner message={query.error} onRetry={query.reload} /> : null}

      <Card>
        <CardContent className="p-0">
          {query.loading && !query.data ? (
            <div className="space-y-3 p-6">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : null}

          {query.data && query.data.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<FolderKanban className="h-6 w-6" aria-hidden="true" />}
                title="No projects yet"
                description="Create a project to configure a race, build a track and eventually render a video."
                action={
                  <Button onClick={() => setCreateOpen(true)}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Create your first project
                  </Button>
                }
              />
            </div>
          ) : null}

          {query.data && query.data.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Races</TableHead>
                  <TableHead>Tracks</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.map((project) => (
                  <TableRow key={project.id}>
                    <TableCell>
                      <Link
                        to={`/projects/${project.id}`}
                        className="font-medium hover:text-primary hover:underline"
                      >
                        {project.name}
                      </Link>
                      {project.description ? (
                        <p className="mt-0.5 max-w-md truncate text-xs text-muted-foreground">
                          {project.description}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={projectStatusVariant(project.status)}>{project.status}</Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">{project._count.races}</TableCell>
                    <TableCell className="tabular-nums">{project._count.tracks}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatDate(project.updatedAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Rename ${project.name}`}
                          onClick={() => setRenameTarget(project)}
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${project.name}`}
                          onClick={() => setDeleteTarget(project)}
                        >
                          <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>

      <CreateProjectDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={query.reload}
      />
      <RenameProjectDialog
        project={renameTarget}
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRenameTarget(null);
          }
        }}
        onUpdated={query.reload}
      />
      <DeleteProjectDialog
        project={deleteTarget}
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        onDeleted={query.reload}
      />
    </div>
  );
}
