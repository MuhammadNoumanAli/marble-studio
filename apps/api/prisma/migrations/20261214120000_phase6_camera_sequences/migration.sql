-- Phase 6: persist one camera sequence per race.
CREATE TABLE "CameraSequence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "raceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "aspect" TEXT NOT NULL DEFAULT 'landscape',
    "configJson" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CameraSequence_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "Race" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CameraSequence_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CameraSequence_raceId_key" ON "CameraSequence"("raceId");
CREATE INDEX "CameraSequence_projectId_idx" ON "CameraSequence"("projectId");
