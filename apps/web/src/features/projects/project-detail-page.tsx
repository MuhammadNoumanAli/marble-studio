import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@marble-studio/ui";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Clapperboard,
  Flag,
  Image as ImageIcon,
  Map as MapIcon,
  Pencil,
  Trash2,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { projectStatusVariant } from "@/lib/status";
import type { ProjectSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { DeleteProjectDialog, RenameProjectDialog } from "./project-dialogs";

interface ProjectModule {
  title: string;
  phase: string;
  description: string;
  icon: LucideIcon;
  to: string;
  available?: boolean;
  action?: string;
}

const modules: ProjectModule[] = [
  {
    title: "Race Designer",
    phase: "Phase 3",
    description: "Countries, flags, marble colors, materials and the saved roster snapshot.",
    icon: Wand2,
    to: "designer",
    available: true,
    action: "Open designer",
  },
  {
    title: "Track Builder",
    phase: "Phase 4",
    description: "Environments, track components and the obstacle library.",
    icon: MapIcon,
    to: "track",
    available: true,
    action: "Open builder",
  },
  {
    title: "Race Day",
    phase: "Phase 5",
    description:
      "Run a deterministic 60 Hz race on a saved track, replay the trace and review persisted standings.",
    icon: Flag,
    to: "races",
    available: true,
    action: "Open race day",
  },
  {
    title: "Camera System",
    phase: "Phase 6",
    description:
      "Six-shot timelines, rig presets, deterministic evaluation and 16:9 or 9:16 framing.",
    icon: Camera,
    to: "cameras",
    available: true,
    action: "Open cameras",
  },
  {
    title: "Video Production",
    phase: "Phase 7–8",
    description: "Render jobs, encoding, audio mixing and final exports.",
    icon: Clapperboard,
    to: "production",
  },
  {
    title: "Thumbnail Studio",
    phase: "Phase 9",
    description: "1280×720 layered thumbnails with flags and winner emphasis.",
    icon: ImageIcon,
    to: "thumbnails",
    available: true,
    action: "Open studio",
  },
];

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const query = useApiQuery(() => api.projects.get(projectId ?? ""), [projectId]);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const project = query.data as ProjectSummary | null;

  if (query.loading && !project) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="space-y-4">
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All projects
        </Link>
        <ErrorBanner
          title="Project not available"
          message={query.error ?? "The project could not be loaded."}
          onRetry={query.reload}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All projects
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{project.name}</h1>
            <Badge variant={projectStatusVariant(project.status)}>{project.status}</Badge>
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {project.description || "No description yet."}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Updated {formatDate(project.updatedAt)} · Created {formatDate(project.createdAt)}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setRenameOpen(true)}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
            Rename
          </Button>
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Delete
          </Button>
        </div>
      </div>

      {query.error ? <ErrorBanner message={query.error} onRetry={query.reload} /> : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="p-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Races</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{project._count.races}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Tracks</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{project._count.tracks}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Thumbnails</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{project._count.thumbnails}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {modules.map((module) => {
          const Icon = module.icon;
          return (
            <Link
              key={module.title}
              to={`/projects/${project.id}/${module.to}`}
              className="group rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/40 hover:bg-card/80"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <Badge variant="outline">{module.phase}</Badge>
              </div>
              <p className="mt-4 font-medium">{module.title}</p>
              <p className="mt-1 text-sm text-muted-foreground">{module.description}</p>
              <span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary">
                {module.available ? (module.action ?? "Open") : "Not built yet"}
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </Link>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Project scope</CardTitle>
          <CardDescription>
            Races and their participant snapshots persist through the Race Designer, track layouts
            persist through the Track Builder, and Race Day runs them at a fixed 60 Hz and stores
            the trace plus final standings. Camera timelines are saved per race and preview the
            stored trace; render and publishing screens are added in their roadmap phases and
            explain what is missing instead of showing mock controls.
          </CardDescription>
        </CardHeader>
      </Card>

      <RenameProjectDialog
        project={project}
        open={renameOpen}
        onOpenChange={setRenameOpen}
        onUpdated={query.reload}
      />
      <DeleteProjectDialog
        project={project}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={() => navigate("/projects")}
      />
    </div>
  );
}
