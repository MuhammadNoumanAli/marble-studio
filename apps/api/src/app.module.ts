import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { validateEnv } from "./config/env.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { CamerasModule } from "./modules/cameras/cameras.module.js";
import { AudioModule } from "./modules/audio/audio.module.js";
import { ExportsModule } from "./modules/exports/exports.module.js";
import { RenderJobsModule } from "./modules/render-jobs/render-jobs.module.js";
import { DashboardModule } from "./modules/dashboard/dashboard.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MediaModule } from "./modules/media/media.module.js";
import { ObstaclesModule } from "./modules/obstacles/obstacles.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { RacesModule } from "./modules/races/races.module.js";
import { RealtimeModule } from "./modules/realtime/realtime.module.js";
import { SettingsModule } from "./modules/settings/settings.module.js";
import { SimulationModule } from "./modules/simulation/simulation.module.js";
import { ThumbnailsModule } from "./modules/thumbnails/thumbnails.module.js";
import { TracksModule } from "./modules/tracks/tracks.module.js";
import { YoutubeModule } from "./modules/youtube/youtube.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: [".env"],
      validate: validateEnv,
    }),
    PrismaModule,
    HealthModule,
    DashboardModule,
    ProjectsModule,
    RacesModule,
    SimulationModule,
    TracksModule,
    CamerasModule,
    AudioModule,
    ExportsModule,
    RenderJobsModule,
    ThumbnailsModule,
    YoutubeModule,
    MediaModule,
    ObstaclesModule,
    SettingsModule,
    RealtimeModule,
  ],
})
export class AppModule {}
