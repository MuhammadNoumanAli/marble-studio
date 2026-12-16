-- Phase 10.1: persist resumable upload recovery state and per-stage markers.
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionUriEnc" TEXT;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionApprovedAt" DATETIME;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionAccountId" TEXT;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionChecksum" TEXT;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionTotalBytes" INTEGER;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionConfirmedOffset" INTEGER;
ALTER TABLE "YouTubeUpload" ADD COLUMN "sessionLastRequestEnd" INTEGER;
ALTER TABLE "YouTubeUpload" ADD COLUMN "thumbnailAppliedChecksum" TEXT;
ALTER TABLE "YouTubeUpload" ADD COLUMN "playlistAppliedId" TEXT;
