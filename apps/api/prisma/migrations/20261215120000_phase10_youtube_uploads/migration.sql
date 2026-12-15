-- Phase 10: link upload records to a prepared custom thumbnail while retaining history.
ALTER TABLE "YouTubeUpload" ADD COLUMN "thumbnailId" TEXT REFERENCES "Thumbnail"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "YouTubeUpload_thumbnailId_idx" ON "YouTubeUpload"("thumbnailId");
