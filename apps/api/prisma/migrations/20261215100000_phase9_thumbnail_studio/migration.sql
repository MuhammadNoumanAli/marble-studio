-- Phase 9: Thumbnail Studio config hashing and export metadata.
ALTER TABLE "Thumbnail" ADD COLUMN "configVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Thumbnail" ADD COLUMN "configHash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Thumbnail" ADD COLUMN "exportFormat" TEXT;
ALTER TABLE "Thumbnail" ADD COLUMN "exportBytes" INTEGER;
ALTER TABLE "Thumbnail" ADD COLUMN "exportChecksum" TEXT;
ALTER TABLE "Thumbnail" ADD COLUMN "exportedAt" DATETIME;
