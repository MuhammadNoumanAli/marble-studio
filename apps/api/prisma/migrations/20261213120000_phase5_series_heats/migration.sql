-- Phase 5 remediation: persist executed series heats.
CREATE TABLE "SimulationHeat" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "heatIndex" INTEGER NOT NULL,
    "bye" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "participantIdsJson" TEXT NOT NULL,
    "advancedParticipantIdsJson" TEXT NOT NULL,
    "startTick" INTEGER NOT NULL,
    "endTick" INTEGER NOT NULL,
    "countdownTicks" INTEGER NOT NULL DEFAULT 0,
    "resultJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SimulationHeat_runId_fkey" FOREIGN KEY ("runId") REFERENCES "SimulationRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SimulationHeat_runId_round_heatIndex_key" ON "SimulationHeat"("runId", "round", "heatIndex");
CREATE INDEX "SimulationHeat_runId_idx" ON "SimulationHeat"("runId");
