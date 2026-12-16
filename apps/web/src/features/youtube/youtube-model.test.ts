import { describe, expect, it } from "vitest";
import type { YouTubeUploadRecord } from "../../lib/types";
import {
  approvalBlocker,
  canEditUploadStatus,
  canReconcileStatus,
  categoryLabel,
  formatTagsInput,
  isCancellableStatus,
  oauthNoticeFromSearch,
  parseLocalSchedule,
  parseTagsInput,
  privacyLabel,
  toDateTimeLocalValue,
  uploadStageText,
  uploadStatusLabel,
  uploadStatusVariant,
  validateDraftForm,
  validatePlaylistId,
  type DraftFormValues,
} from "./youtube-model.js";

function formValues(overrides: Partial<DraftFormValues> = {}): DraftFormValues {
  return {
    accountId: "acct-1",
    videoExportId: "export-1",
    thumbnailId: "",
    title: "Marble race final",
    description: "Full race replay",
    tagsInput: "marbles, race, 4k",
    categoryId: "24",
    playlistId: "",
    privacyStatus: "private",
    publishAtLocal: "",
    ...overrides,
  };
}

function uploadRecord(overrides: Partial<YouTubeUploadRecord> = {}): YouTubeUploadRecord {
  const base: YouTubeUploadRecord = {
    id: "upload-1",
    accountId: "acct-1",
    account: {
      id: "acct-1",
      channelId: "UC123",
      channelTitle: "Marble Channel",
      avatarUrl: null,
      status: "CONNECTED",
    },
    videoExportId: "export-1",
    videoExport: {
      id: "export-1",
      renderJobId: "job-1",
      raceId: "race-1",
      raceName: "Finals",
      projectId: "project-1",
      projectName: "Winter Cup",
      relativePath: "exports/finals.mp4",
      format: "mp4",
      width: 1280,
      height: 720,
      fps: 60,
      durationSec: 42.5,
      bytes: 1024,
      checksum: "abc",
      createdAt: "2026-12-15T00:00:00.000Z",
      downloadUrl: "/api/render-jobs/job-1/download",
    },
    thumbnailId: null,
    thumbnail: null,
    youtubeVideoId: null,
    youtubeUrl: null,
    status: "DRAFT",
    title: "Marble race final",
    description: "Full race replay",
    tags: ["marbles"],
    categoryId: "24",
    playlistId: null,
    privacyStatus: "private",
    publishAt: null,
    progress: 0,
    errorMessage: null,
    approvedAt: null,
    uploadedAt: null,
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  return { ...base, ...overrides };
}

describe("youtube model", () => {
  it("parses tag input within YouTube limits", () => {
    expect(parseTagsInput(" marbles, race ,, 4k ")).toEqual({
      tags: ["marbles", "race", "4k"],
      error: null,
    });
    expect(parseTagsInput("one\ntwo")).toEqual({ tags: ["one", "two"], error: null });
    expect(formatTagsInput(["marbles", "race"])).toBe("marbles, race");
    expect(parseTagsInput("")).toEqual({ tags: [], error: null });
  });

  it("rejects tag lists that exceed count, length or total character limits", () => {
    const many = Array.from({ length: 51 }, (_, index) => `t${index}`).join(",");
    expect(parseTagsInput(many).error).toMatch(/At most 50 tags/);
    expect(parseTagsInput("a".repeat(51)).error).toMatch(/at most 50 characters/);
    const longTags = Array.from({ length: 12 }, () => "a".repeat(50)).join(",");
    expect(parseTagsInput(longTags).error).toMatch(/total 600 characters/);
  });

  it("round-trips local schedule values and rejects invalid input", () => {
    const iso = "2026-12-20T18:30:00.000Z";
    const local = toDateTimeLocalValue(iso);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const parsed = parseLocalSchedule(local);
    expect(parsed.error).toBeNull();
    expect(parsed.iso).toBe(iso);
    expect(parseLocalSchedule("")).toEqual({ iso: null, error: null });
    expect(parseLocalSchedule("not-a-date").error).toMatch(/valid schedule/);
    expect(toDateTimeLocalValue(null)).toBe("");
  });

  it("validates draft form values and normalizes empty optional fields", () => {
    const now = Date.parse("2026-12-15T12:00:00.000Z");
    const result = validateDraftForm(
      formValues({
        title: "  Final race  ",
        playlistId: " PL_123-abc ",
        publishAtLocal: "2026-12-20T10:30",
      }),
      { now },
    );
    expect(result.errors).toEqual({});
    expect(result.value).toMatchObject({
      title: "Final race",
      tags: ["marbles", "race", "4k"],
      playlistId: "PL_123-abc",
      thumbnailId: null,
      publishAt: new Date("2026-12-20T10:30").toISOString(),
    });
    const blankOptional = validateDraftForm(formValues({ thumbnailId: "", playlistId: " " }), {
      now,
    });
    expect(blankOptional.value).toMatchObject({
      thumbnailId: null,
      playlistId: null,
      publishAt: null,
    });
  });

  it("reports field errors for invalid draft metadata and schedules", () => {
    const now = Date.parse("2026-12-15T12:00:00.000Z");
    const empty = validateDraftForm(
      formValues({
        accountId: "",
        videoExportId: "",
        title: "   ",
        description: "x".repeat(5001),
        tagsInput: "ok, " + "y".repeat(51),
        categoryId: "999",
        playlistId: "bad id!",
        publishAtLocal: "2026-12-20T10:30",
        privacyStatus: "public",
      }),
      { now },
    );
    expect(empty.value).toBeNull();
    expect(empty.errors.accountId).toBeTruthy();
    expect(empty.errors.videoExportId).toBeTruthy();
    expect(empty.errors.title).toBeTruthy();
    expect(empty.errors.description).toBeTruthy();
    expect(empty.errors.tags).toBeTruthy();
    expect(empty.errors.categoryId).toBeTruthy();
    expect(empty.errors.playlistId).toBeTruthy();
    expect(empty.errors.publishAt).toMatch(/must remain private/);

    const past = validateDraftForm(formValues({ publishAtLocal: "2020-01-01T00:00" }), { now });
    expect(past.errors.publishAt).toMatch(/future/);
  });

  it("maps OAuth callback params to safe notices", () => {
    expect(oauthNoticeFromSearch({ get: () => null })).toBeNull();
    expect(oauthNoticeFromSearch({ get: (key) => (key === "connected" ? "1" : null) })).toEqual(
      expect.objectContaining({ kind: "success" }),
    );
    expect(
      oauthNoticeFromSearch({
        get: (key) => (key === "error" ? "access_denied" : null),
      }),
    ).toEqual(
      expect.objectContaining({ kind: "error", text: expect.stringMatching(/cancelled/i) }),
    );
    expect(
      oauthNoticeFromSearch({
        get: (key) => (key === "error" ? "something_unknown" : null),
      }),
    ).toEqual(expect.objectContaining({ kind: "error", text: expect.stringMatching(/failed/i) }));
  });

  it("blocks approval unless the draft is ready and the channel is connected", () => {
    const now = Date.parse("2026-12-15T12:00:00.000Z");
    expect(approvalBlocker(uploadRecord(), now)).toBeNull();
    expect(
      approvalBlocker(
        uploadRecord({
          account: { ...uploadRecord().account, status: "REAUTH_REQUIRED" },
        }),
        now,
      ),
    ).toMatch(/Reconnect/);
    expect(
      approvalBlocker(
        uploadRecord({
          account: { ...uploadRecord().account, status: "REVOKED" },
        }),
        now,
      ),
    ).toMatch(/disconnected/);
    expect(
      approvalBlocker(uploadRecord({ videoExport: null, videoExportId: "gone" }), now),
    ).toMatch(/video export/);
    expect(approvalBlocker(uploadRecord({ thumbnailId: "thumb-1", thumbnail: null }), now)).toMatch(
      /thumbnail was deleted/,
    );
    expect(
      approvalBlocker(
        uploadRecord({
          publishAt: "2026-12-20T10:00:00.000Z",
          privacyStatus: "unlisted",
        }),
        now,
      ),
    ).toMatch(/private/);
    expect(approvalBlocker(uploadRecord({ publishAt: "2026-12-01T10:00:00.000Z" }), now)).toMatch(
      /past/,
    );
    expect(approvalBlocker(uploadRecord({ status: "UPLOADING" }), now)).toMatch(/in progress/);
    expect(approvalBlocker(uploadRecord({ status: "PUBLISHED" }), now)).toMatch(
      /already on YouTube/,
    );
    expect(
      approvalBlocker(uploadRecord({ status: "FAILED", errorMessage: "quota" }), now),
    ).toBeNull();
    expect(approvalBlocker(uploadRecord({ status: "CANCELLED" }), now)).toBeNull();
    expect(approvalBlocker(uploadRecord({ status: "RECONCILIATION_REQUIRED" }), now)).toMatch(
      /manual reconciliation/,
    );
    expect(
      approvalBlocker(uploadRecord({ status: "FAILED", youtubeVideoId: "existingVideo" }), now),
    ).toBeNull();
  });

  it("maps statuses, privacy and cancellation helpers", () => {
    expect(uploadStatusLabel("AWAITING_APPROVAL")).toBe("Awaiting approval");
    expect(uploadStatusLabel("RECONCILIATION_REQUIRED")).toBe("Reconciliation required");
    expect(uploadStatusVariant("RECONCILIATION_REQUIRED")).toBe("warning");
    expect(uploadStatusVariant("PUBLISHED")).toBe("success");
    expect(uploadStatusVariant("FAILED")).toBe("destructive");
    expect(uploadStageText("UPLOADING", 45)).toMatch(/resumably/);
    expect(uploadStageText("PROCESSING", 96)).toMatch(/Thumbnail set/);
    expect(uploadStageText("RECONCILIATION_REQUIRED", 0)).toMatch(/YouTube Studio/);
    expect(privacyLabel("private")).toBe("Private");
    expect(categoryLabel("24")).toBe("Entertainment (24)");
    expect(isCancellableStatus("DRAFT")).toBe(true);
    expect(isCancellableStatus("UPLOADING")).toBe(true);
    expect(isCancellableStatus("FAILED")).toBe(false);
    expect(isCancellableStatus("RECONCILIATION_REQUIRED")).toBe(false);
    expect(isCancellableStatus("PUBLISHED")).toBe(false);
  });

  it("allows editing only terminal safe statuses and validates playlist updates", () => {
    expect(canEditUploadStatus("DRAFT")).toBe(true);
    expect(canEditUploadStatus("FAILED")).toBe(true);
    expect(canEditUploadStatus("CANCELLED")).toBe(true);
    expect(canEditUploadStatus("AWAITING_APPROVAL")).toBe(false);
    expect(canEditUploadStatus("UPLOADING")).toBe(false);
    expect(canEditUploadStatus("PROCESSING")).toBe(false);
    expect(canEditUploadStatus("PUBLISHED")).toBe(false);
    expect(canEditUploadStatus("SCHEDULED")).toBe(false);
    expect(canEditUploadStatus("RECONCILIATION_REQUIRED")).toBe(false);
    expect(canReconcileStatus("RECONCILIATION_REQUIRED")).toBe(true);
    expect(canReconcileStatus("FAILED")).toBe(false);
    expect(validatePlaylistId(" PL_123-abc ")).toEqual({ value: "PL_123-abc", error: null });
    expect(validatePlaylistId("   ")).toEqual({ value: null, error: null });
    expect(validatePlaylistId("bad id!").error).toMatch(/Playlist ID/);
  });
});
