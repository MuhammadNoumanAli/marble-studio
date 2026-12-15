import { Skeleton } from "@marble-studio/ui";
import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { DashboardPage } from "@/features/dashboard/dashboard-page";
import { NotAvailablePage } from "@/features/not-available/not-available-page";
import { ProjectDetailPage } from "@/features/projects/project-detail-page";
import { ProjectsPage } from "@/features/projects/projects-page";
import { SettingsPage } from "@/features/settings/settings-page";
import { AppLayout } from "./app-layout";
import { AppErrorBoundary } from "./error-boundary";

const SimulationLabPage = lazy(() =>
  import("@/features/simulation/simulation-lab-page").then((module) => ({
    default: module.SimulationLabPage,
  })),
);

const FlagLabPage = lazy(() =>
  import("@/features/flags/flag-lab-page").then((module) => ({
    default: module.FlagLabPage,
  })),
);

const RaceDesignerPage = lazy(() =>
  import("@/features/designer/race-designer-page").then((module) => ({
    default: module.RaceDesignerPage,
  })),
);

const TrackBuilderPage = lazy(() =>
  import("@/features/track/track-builder-page").then((module) => ({
    default: module.TrackBuilderPage,
  })),
);

const RaceDayPage = lazy(() =>
  import("@/features/race/race-day-page").then((module) => ({
    default: module.RaceDayPage,
  })),
);

const RaceReplayPage = lazy(() =>
  import("@/features/race/race-replay-page").then((module) => ({
    default: module.RaceReplayPage,
  })),
);

const CameraPage = lazy(() =>
  import("@/features/cameras/camera-page").then((module) => ({
    default: module.CameraPage,
  })),
);

const ProductionPage = lazy(() =>
  import("@/features/production/production-page").then((module) => ({
    default: module.ProductionPage,
  })),
);

const ThumbnailStudioPage = lazy(() =>
  import("@/features/thumbnails/thumbnail-studio-page").then((module) => ({
    default: module.ThumbnailStudioPage,
  })),
);

const YoutubeManagerPage = lazy(() =>
  import("@/features/youtube/youtube-manager-page").then((module) => ({
    default: module.YoutubeManagerPage,
  })),
);

export function App() {
  return (
    <AppErrorBoundary>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:projectId" element={<ProjectDetailPage />} />
          <Route
            path="simulation"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <SimulationLabPage />
              </Suspense>
            }
          />
          <Route
            path="flags"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <FlagLabPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/designer"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <RaceDesignerPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/track"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <TrackBuilderPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/races"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <RaceDayPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/races/:raceId"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <RaceReplayPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/cameras"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <CameraPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/production"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <ProductionPage />
              </Suspense>
            }
          />
          <Route
            path="projects/:projectId/thumbnails"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <ThumbnailStudioPage />
              </Suspense>
            }
          />
          <Route
            path="youtube"
            element={
              <Suspense fallback={<Skeleton className="h-96 w-full" />}>
                <YoutubeManagerPage />
              </Suspense>
            }
          />
          <Route path="settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={<NotAvailablePage title="Page not found" phase="—" notFound />}
          />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
