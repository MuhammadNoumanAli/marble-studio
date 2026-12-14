-- Phase 8: persist render options (overlays, audio mix choices, filename).
ALTER TABLE "RenderJob" ADD COLUMN "optionsJson" TEXT NOT NULL DEFAULT '{}';
