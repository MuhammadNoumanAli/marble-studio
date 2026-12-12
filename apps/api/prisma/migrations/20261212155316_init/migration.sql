-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Race" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "trackId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "raceType" TEXT NOT NULL DEFAULT 'LAST_STANDING',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "participantCount" INTEGER NOT NULL DEFAULT 0,
    "seed" TEXT NOT NULL,
    "simulationVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "configJson" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Race_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Race_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Track" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "configJson" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Track_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Obstacle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "colliderType" TEXT NOT NULL,
    "difficulty" INTEGER NOT NULL DEFAULT 1,
    "defaultConfigJson" TEXT NOT NULL DEFAULT '{}',
    "isBuiltIn" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RaceParticipant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "raceId" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "seedIndex" INTEGER NOT NULL,
    "marbleSize" REAL NOT NULL DEFAULT 0.2,
    "marbleMass" REAL NOT NULL DEFAULT 1.0,
    "colorPrimary" TEXT NOT NULL,
    "colorSecondary" TEXT,
    "appearanceJson" TEXT NOT NULL DEFAULT '{}',
    "startPositionJson" TEXT NOT NULL DEFAULT '{}',
    "placement" INTEGER,
    "eliminatedTick" INTEGER,
    "isWinner" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "RaceParticipant_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SimulationRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "raceId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "seed" TEXT NOT NULL,
    "simulationVersion" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "fixedTimestep" REAL NOT NULL DEFAULT 0.0166666667,
    "frameCount" INTEGER,
    "durationTicks" INTEGER,
    "tracePath" TEXT,
    "eventsPath" TEXT,
    "traceBytes" INTEGER,
    "traceChecksum" TEXT,
    "resultJson" TEXT,
    "errorMessage" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SimulationRun_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RenderJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "raceId" TEXT NOT NULL,
    "simulationRunId" TEXT,
    "type" TEXT NOT NULL DEFAULT 'LONG_FORM',
    "preset" TEXT NOT NULL DEFAULT 'STANDARD',
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "fps" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "stage" TEXT,
    "progress" REAL NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "workerId" TEXT,
    "pageTokenHash" TEXT,
    "pageTokenExpiresAt" DATETIME,
    "logsPath" TEXT,
    "outputPath" TEXT,
    "errorMessage" TEXT,
    "queuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "heartbeatAt" DATETIME,
    "finishedAt" DATETIME,
    CONSTRAINT "RenderJob_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RenderJob_simulationRunId_fkey" FOREIGN KEY ("simulationRunId") REFERENCES "SimulationRun" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "license" TEXT,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaAsset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Thumbnail" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "raceId" TEXT,
    "name" TEXT NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 1280,
    "height" INTEGER NOT NULL DEFAULT 720,
    "configJson" TEXT NOT NULL,
    "previewPath" TEXT,
    "exportPath" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Thumbnail_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Thumbnail_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VideoExport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "renderJobId" TEXT NOT NULL,
    "raceId" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'mp4',
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "fps" INTEGER NOT NULL,
    "durationSec" REAL NOT NULL,
    "bytes" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VideoExport_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "RenderJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "VideoExport_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "YouTubeAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "channelId" TEXT NOT NULL,
    "channelTitle" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "accessTokenEnc" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "tokenExpiresAt" DATETIME NOT NULL,
    "scopes" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONNECTED',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "YouTubeUpload" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "videoExportId" TEXT,
    "accountId" TEXT NOT NULL,
    "youtubeVideoId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "categoryId" TEXT NOT NULL DEFAULT '24',
    "playlistId" TEXT,
    "privacyStatus" TEXT NOT NULL DEFAULT 'private',
    "publishAt" DATETIME,
    "progress" REAL NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "approvedAt" DATETIME,
    "uploadedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "YouTubeUpload_videoExportId_fkey" FOREIGN KEY ("videoExportId") REFERENCES "VideoExport" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "YouTubeUpload_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "YouTubeAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE INDEX "Project_updatedAt_idx" ON "Project"("updatedAt");

-- CreateIndex
CREATE INDEX "Race_projectId_idx" ON "Race"("projectId");

-- CreateIndex
CREATE INDEX "Race_projectId_status_idx" ON "Race"("projectId", "status");

-- CreateIndex
CREATE INDEX "Track_projectId_idx" ON "Track"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "Obstacle_key_key" ON "Obstacle"("key");

-- CreateIndex
CREATE INDEX "Obstacle_category_idx" ON "Obstacle"("category");

-- CreateIndex
CREATE INDEX "RaceParticipant_raceId_placement_idx" ON "RaceParticipant"("raceId", "placement");

-- CreateIndex
CREATE INDEX "RaceParticipant_countryCode_idx" ON "RaceParticipant"("countryCode");

-- CreateIndex
CREATE UNIQUE INDEX "RaceParticipant_raceId_seedIndex_key" ON "RaceParticipant"("raceId", "seedIndex");

-- CreateIndex
CREATE INDEX "SimulationRun_raceId_createdAt_idx" ON "SimulationRun"("raceId", "createdAt");

-- CreateIndex
CREATE INDEX "SimulationRun_status_idx" ON "SimulationRun"("status");

-- CreateIndex
CREATE INDEX "RenderJob_status_queuedAt_idx" ON "RenderJob"("status", "queuedAt");

-- CreateIndex
CREATE INDEX "RenderJob_raceId_queuedAt_idx" ON "RenderJob"("raceId", "queuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_relativePath_key" ON "MediaAsset"("relativePath");

-- CreateIndex
CREATE INDEX "MediaAsset_type_idx" ON "MediaAsset"("type");

-- CreateIndex
CREATE INDEX "MediaAsset_projectId_idx" ON "MediaAsset"("projectId");

-- CreateIndex
CREATE INDEX "Thumbnail_projectId_idx" ON "Thumbnail"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "VideoExport_renderJobId_key" ON "VideoExport"("renderJobId");

-- CreateIndex
CREATE INDEX "VideoExport_raceId_createdAt_idx" ON "VideoExport"("raceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "YouTubeAccount_channelId_key" ON "YouTubeAccount"("channelId");

-- CreateIndex
CREATE INDEX "YouTubeUpload_status_createdAt_idx" ON "YouTubeUpload"("status", "createdAt");

-- CreateIndex
CREATE INDEX "YouTubeUpload_accountId_idx" ON "YouTubeUpload"("accountId");
