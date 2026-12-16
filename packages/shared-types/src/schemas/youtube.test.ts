import { describe, expect, it } from "vitest";
import {
  YOUTUBE_MAX_TAG_CHARS,
  YOUTUBE_MAX_TAGS,
  YOUTUBE_THUMBNAIL_MAX_BYTES,
  YoutubeUploadCreateSchema,
  YoutubeUploadReconcileSchema,
  YoutubeUploadUpdateSchema,
  isActiveYoutubeUploadStatus,
} from "./youtube.js";

const accountId = "acc-1";
const videoExportId = "exp-1";

describe("youtube upload schemas", () => {
  it("applies safe defaults with private privacy and entertainment category", () => {
    const parsed = YoutubeUploadCreateSchema.parse({
      accountId,
      videoExportId,
      title: "  Grand Final Highlights  ",
    });
    expect(parsed).toEqual({
      accountId,
      videoExportId,
      title: "Grand Final Highlights",
      description: "",
      tags: [],
      categoryId: "24",
      privacyStatus: "private",
    });
    expect(YOUTUBE_THUMBNAIL_MAX_BYTES).toBe(2 * 1024 * 1024);
  });

  it("accepts full metadata, tags, playlist, unlisted/public privacy and scheduled private uploads", () => {
    const parsed = YoutubeUploadCreateSchema.parse({
      accountId,
      videoExportId,
      thumbnailId: "thumb-1",
      title: "Final",
      description: "Description",
      tags: [" marble ", "race"],
      categoryId: "17",
      playlistId: "PL_123-abc",
      privacyStatus: "private",
      publishAt: "2026-12-20T10:00:00+05:00",
    });
    expect(parsed.tags).toEqual(["marble", "race"]);
    expect(parsed.playlistId).toBe("PL_123-abc");
    expect(parsed.thumbnailId).toBe("thumb-1");

    expect(
      YoutubeUploadCreateSchema.parse({
        accountId,
        videoExportId,
        title: "Public",
        privacyStatus: "public",
        publishAt: null,
      }).publishAt,
    ).toBeNull();
  });

  it("rejects unknown keys, status injection and invalid metadata limits", () => {
    const base = { accountId, videoExportId, title: "Title" };
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, status: "UPLOADING" }).success).toBe(
      false,
    );
    expect(
      YoutubeUploadCreateSchema.safeParse({ ...base, approvedAt: new Date().toISOString() })
        .success,
    ).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, title: "   " }).success).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, title: "x".repeat(101) }).success).toBe(
      false,
    );
    expect(
      YoutubeUploadCreateSchema.safeParse({ ...base, description: "x".repeat(5001) }).success,
    ).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, categoryId: "99" }).success).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, privacyStatus: "hidden" }).success).toBe(
      false,
    );
    expect(
      YoutubeUploadCreateSchema.safeParse({ ...base, playlistId: "bad playlist!" }).success,
    ).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, playlistId: "" }).success).toBe(false);
    expect(
      YoutubeUploadCreateSchema.safeParse({ ...base, publishAt: "2026-12-20T10:00:00" }).success,
    ).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, publishAt: "not-a-date" }).success).toBe(
      false,
    );
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, tags: [""] }).success).toBe(false);
    expect(YoutubeUploadCreateSchema.safeParse({ ...base, tags: ["x".repeat(51)] }).success).toBe(
      false,
    );
    expect(
      YoutubeUploadCreateSchema.safeParse({
        ...base,
        tags: Array.from({ length: YOUTUBE_MAX_TAGS + 1 }, (_, i) => `t${i}`),
      }).success,
    ).toBe(false);
    expect(
      YoutubeUploadCreateSchema.safeParse({
        ...base,
        tags: Array(YOUTUBE_MAX_TAGS).fill("abcdefghijk"),
      }).success,
    ).toBe(false);
    expect(YOUTUBE_MAX_TAG_CHARS).toBe(500);
  });

  it("requires scheduled uploads to stay private", () => {
    const base = { accountId, videoExportId, title: "Title" };
    expect(
      YoutubeUploadCreateSchema.safeParse({
        ...base,
        privacyStatus: "public",
        publishAt: "2026-12-20T10:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      YoutubeUploadCreateSchema.safeParse({
        ...base,
        privacyStatus: "unlisted",
        publishAt: "2026-12-20T10:00:00Z",
      }).success,
    ).toBe(false);
  });

  it("validates partial updates and rejects empty updates or status changes", () => {
    expect(YoutubeUploadUpdateSchema.parse({ title: " Updated " }).title).toBe("Updated");
    expect(YoutubeUploadUpdateSchema.parse({ playlistId: null }).playlistId).toBeNull();
    expect(YoutubeUploadUpdateSchema.parse({ publishAt: null }).publishAt).toBeNull();
    expect(YoutubeUploadUpdateSchema.safeParse({}).success).toBe(false);
    expect(YoutubeUploadUpdateSchema.safeParse({ status: "PUBLISHED" }).success).toBe(false);
    expect(YoutubeUploadUpdateSchema.safeParse({ videoExportId }).success).toBe(false);
    const scheduled = YoutubeUploadUpdateSchema.parse({
      privacyStatus: "private",
      publishAt: "2026-12-20T10:00:00Z",
    });
    expect(scheduled.publishAt).toBe("2026-12-20T10:00:00Z");
  });

  it("identifies active upload states that need polling", () => {
    expect(isActiveYoutubeUploadStatus("AWAITING_APPROVAL")).toBe(true);
    expect(isActiveYoutubeUploadStatus("UPLOADING")).toBe(true);
    expect(isActiveYoutubeUploadStatus("PROCESSING")).toBe(true);
    expect(isActiveYoutubeUploadStatus("DRAFT")).toBe(false);
    expect(isActiveYoutubeUploadStatus("PUBLISHED")).toBe(false);
    expect(isActiveYoutubeUploadStatus("FAILED")).toBe(false);
    expect(isActiveYoutubeUploadStatus("RECONCILIATION_REQUIRED")).toBe(false);
  });

  it("requires explicit confirmation before a reconciliation-pending upload can be retried", () => {
    expect(YoutubeUploadReconcileSchema.parse({ confirmNoVideoCreated: true })).toEqual({
      confirmNoVideoCreated: true,
    });
    expect(YoutubeUploadReconcileSchema.safeParse({ confirmNoVideoCreated: false }).success).toBe(
      false,
    );
    expect(YoutubeUploadReconcileSchema.safeParse({}).success).toBe(false);
    expect(
      YoutubeUploadReconcileSchema.safeParse({ confirmNoVideoCreated: true, extra: 1 }).success,
    ).toBe(false);
  });
});
