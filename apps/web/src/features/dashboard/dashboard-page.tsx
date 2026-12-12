import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "@marble-studio/ui";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  FolderKanban,
  HardDrive,
  RefreshCw,
  Trophy,
  Users,
} from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { formatBytes, formatCount, formatDate } from "@/lib/format";
import { projectStatusVariant } from "@/lib/status";
import type { DashboardSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { useAppStore } from "@/stores/app-store";
import { ErrorBanner } from "../shared/error-banner";

function StatCard({
  label,
  value,
  icon,
  hint,
  testId,
  accent,
}: {
  label: string;
  value: number;
  icon: ReactNode;
  hint: string;
  testId: string;
  accent?: boolean;
}) {
  return (
    <Card className={cn(accent && "stat-glow border-primary/30")}>
      <CardContent className="flex items-start justify-between gap-3 p-5">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {label}
          </p>
          <p className="mt-2 text-3xl font-semibold tabular-nums" data-testid={testId}>
            {formatCount(value)}
          </p>
          <p className="mt-1 truncate text-xs text-muted-foreground">{hint}</p>
        </div>
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          {icon}
        </div>
      </CardContent>
    </Card>
  );
}

function DashboardContent({ data }: { data: DashboardSummary }) {
  const queue = data.counts.queuedRenderJobs + data.counts.activeRenderJobs;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard
          label="Projects"
          value={data.counts.projects}
          hint="Stored in SQLite"
          testId="stat-projects"
          icon={<FolderKanban className="h-4 w-4" aria-hidden="true" />}
          accent
        />
        <StatCard
          label="Races"
          value={data.counts.races}
          hint="Configured races across projects"
          testId="stat-races"
          icon={<Trophy className="h-4 w-4" aria-hidden="true" />}
        />
        <StatCard
          label="Completed videos"
          value={data.counts.completedVideos}
          hint="VideoExport records"
          testId="stat-videos"
          icon={<Film className="h-4 w-4" aria-hidden="true" />}
        />
        <StatCard
          label="Render queue"
          value={queue}
          hint={`${data.counts.queuedRenderJobs} queued · ${data.counts.activeRenderJobs} active`}
          testId="stat-queue"
          icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        />
        <StatCard
          label="Failed jobs"
          value={data.counts.failedRenderJobs}
          hint="Render jobs with FAILED status"
          testId="stat-failed"
          icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
        />
        <StatCard
          label="Published uploads"
          value={data.counts.publishedUploads}
          hint="Published or scheduled on YouTube"
          testId="stat-uploads"
          icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Recent projects</CardTitle>
              <CardDescription>Last modified projects in the workspace</CardDescription>
            </div>
            <Link to="/projects" className="text-xs font-medium text-primary hover:underline">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {data.recentProjects.length === 0 ? (
              <EmptyState
                icon={<FolderKanban className="h-6 w-6" aria-hidden="true" />}
                title="No projects yet"
                description="Create a project to start configuring races, tracks and renders."
                action={
                  <Link to="/projects" className="text-sm font-medium text-primary hover:underline">
                    Create the first project
                  </Link>
                }
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Races</TableHead>
                    <TableHead>Tracks</TableHead>
                    <TableHead>Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.recentProjects.map((project) => (
                    <TableRow key={project.id}>
                      <TableCell className="font-medium">
                        <Link
                          to={`/projects/${project.id}`}
                          className="hover:text-primary hover:underline"
                        >
                          {project.name}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge variant={projectStatusVariant(project.status)}>
                          {project.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums">{project._count.races}</TableCell>
                      <TableCell className="tabular-nums">{project._count.tracks}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {formatDate(project.updatedAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Storage</CardTitle>
            <CardDescription>Measured from disk and export records</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg border border-border bg-background/40 p-3">
              <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/10 text-primary">
                <HardDrive className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Storage directory</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatBytes(data.storage.totalBytes)}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-lg border border-border bg-background/40 p-3">
              <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/10 text-primary">
                <Download className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Exported videos</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatBytes(data.storage.exportBytes)}
                </p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Export size is the sum of <code>VideoExport.bytes</code>; total size also includes the
              database, traces and thumbnails.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Recent exports</CardTitle>
          <CardDescription>Completed MP4 files recorded in the database</CardDescription>
        </CardHeader>
        <CardContent>
          {data.recentExports.length === 0 ? (
            <EmptyState
              icon={<Film className="h-6 w-6" aria-hidden="true" />}
              title="No video exports yet"
              description="Video rendering and FFmpeg export arrive in Phase 7–8. This list stays empty until then."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Race</TableHead>
                  <TableHead>Project</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recentExports.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="font-medium">{item.race.name}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {item.race.project.name}
                    </TableCell>
                    <TableCell className="tabular-nums">{formatBytes(item.bytes)}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatDate(item.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

export function DashboardPage() {
  const query = useApiQuery(() => api.dashboard(), []);
  const markRefreshed = useAppStore((state) => state.markDashboardRefreshed);
  const lastRefresh = useAppStore((state) => state.lastDashboardRefreshAt);

  useEffect(() => {
    if (query.data) {
      markRefreshed(new Date().toISOString());
    }
  }, [query.data, markRefreshed]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {lastRefresh
              ? `Last refreshed ${formatDate(lastRefresh)}`
              : "Aggregates read directly from the local database"}
          </p>
        </div>
        <Button variant="outline" onClick={query.reload} disabled={query.loading}>
          <RefreshCw
            className={cn("h-4 w-4", query.loading && "animate-spin")}
            aria-hidden="true"
          />
          Refresh
        </Button>
      </div>

      {query.error ? <ErrorBanner message={query.error} onRetry={query.reload} /> : null}

      {!query.data && query.loading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-32" />
          ))}
        </div>
      ) : null}

      {query.data ? <DashboardContent data={query.data} /> : null}

      {!query.data && !query.loading && !query.error ? (
        <EmptyState
          icon={<Users className="h-6 w-6" aria-hidden="true" />}
          title="No dashboard data"
          description="The API returned no summary. Check that the database is migrated."
        />
      ) : null}
    </div>
  );
}
