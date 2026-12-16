import { z } from "zod";
import { IdSchema } from "./common.js";

/** YouTube's upload metadata limits (YouTube Data API v3 videos.insert). */
export const YOUTUBE_TITLE_MAX_LENGTH = 100;
export const YOUTUBE_DESCRIPTION_MAX_LENGTH = 5000;
export const YOUTUBE_MAX_TAGS = 50;
export const YOUTUBE_TAG_MAX_LENGTH = 50;
export const YOUTUBE_MAX_TAG_CHARS = 500;
/** YouTube rejects thumbnails larger than 2 MB. */
export const YOUTUBE_THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;

export const YOUTUBE_PRIVACY_STATUSES = ["private", "unlisted", "public"] as const;
export const YoutubePrivacyStatusSchema = z.enum(YOUTUBE_PRIVACY_STATUSES);
export type YoutubePrivacyStatus = z.output<typeof YoutubePrivacyStatusSchema>;

export const YOUTUBE_ACCOUNT_STATUSES = ["CONNECTED", "REAUTH_REQUIRED", "REVOKED"] as const;
export const YoutubeAccountStatusSchema = z.enum(YOUTUBE_ACCOUNT_STATUSES);
export type YoutubeAccountStatus = z.output<typeof YoutubeAccountStatusSchema>;

export const YOUTUBE_UPLOAD_STATUSES = [
  "DRAFT",
  "AWAITING_APPROVAL",
  "UPLOADING",
  "PROCESSING",
  "PUBLISHED",
  "SCHEDULED",
  "FAILED",
  "CANCELLED",
  "RECONCILIATION_REQUIRED",
] as const;
export const YoutubeUploadStatusSchema = z.enum(YOUTUBE_UPLOAD_STATUSES);
export type YoutubeUploadStatus = z.output<typeof YoutubeUploadStatusSchema>;

export const YOUTUBE_ACTIVE_UPLOAD_STATUSES = [
  "AWAITING_APPROVAL",
  "UPLOADING",
  "PROCESSING",
] as const;

export function isActiveYoutubeUploadStatus(status: string): boolean {
  return (YOUTUBE_ACTIVE_UPLOAD_STATUSES as readonly string[]).includes(status);
}

export const YOUTUBE_CATEGORY_IDS = [
  "1",
  "2",
  "10",
  "15",
  "17",
  "19",
  "20",
  "22",
  "23",
  "24",
  "25",
  "26",
  "27",
  "28",
] as const;

export type YoutubeCategoryId = (typeof YOUTUBE_CATEGORY_IDS)[number];

export const YOUTUBE_CATEGORIES: ReadonlyArray<{ id: YoutubeCategoryId; name: string }> = [
  { id: "1", name: "Film & Animation" },
  { id: "2", name: "Autos & Vehicles" },
  { id: "10", name: "Music" },
  { id: "15", name: "Pets & Animals" },
  { id: "17", name: "Sports" },
  { id: "19", name: "Travel & Events" },
  { id: "20", name: "Gaming" },
  { id: "22", name: "People & Blogs" },
  { id: "23", name: "Comedy" },
  { id: "24", name: "Entertainment" },
  { id: "25", name: "News & Politics" },
  { id: "26", name: "Howto & Style" },
  { id: "27", name: "Education" },
  { id: "28", name: "Science & Technology" },
];

export const YoutubeCategoryIdSchema = z.enum(YOUTUBE_CATEGORY_IDS);

const PlaylistIdSchema = z
  .string()
  .trim()
  .min(1, "Playlist ID is empty")
  .max(64, "Playlist ID is too long")
  .regex(
    /^[A-Za-z0-9_-]+$/,
    "Playlist ID may only contain letters, digits, underscores and hyphens",
  );

const PublishAtSchema = z.iso.datetime({
  offset: true,
  error: "publishAt must be an ISO-8601 timestamp with a timezone",
});

const TagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Tags cannot be empty")
      .max(YOUTUBE_TAG_MAX_LENGTH, `Each tag must be at most ${YOUTUBE_TAG_MAX_LENGTH} characters`),
  )
  .max(YOUTUBE_MAX_TAGS, `At most ${YOUTUBE_MAX_TAGS} tags are allowed`)
  .refine(
    (tags) => tags.reduce((total, tag) => total + tag.length, 0) <= YOUTUBE_MAX_TAG_CHARS,
    `Tags must total at most ${YOUTUBE_MAX_TAG_CHARS} characters`,
  );

function validateSchedule(
  value: { privacyStatus?: YoutubePrivacyStatus; publishAt?: string | null },
  context: z.RefinementCtx,
): void {
  if (value.publishAt && value.privacyStatus && value.privacyStatus !== "private") {
    context.addIssue({
      code: "custom",
      path: ["publishAt"],
      message: "Scheduled uploads must remain private until their publish time",
    });
  }
}

export const YoutubeUploadCreateSchema = z
  .object({
    accountId: IdSchema,
    videoExportId: IdSchema,
    thumbnailId: IdSchema.nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(
        YOUTUBE_TITLE_MAX_LENGTH,
        `Title must be at most ${YOUTUBE_TITLE_MAX_LENGTH} characters`,
      ),
    description: z
      .string()
      .max(
        YOUTUBE_DESCRIPTION_MAX_LENGTH,
        `Description must be at most ${YOUTUBE_DESCRIPTION_MAX_LENGTH} characters`,
      )
      .default(""),
    tags: TagsSchema.default([]),
    categoryId: YoutubeCategoryIdSchema.default("24"),
    playlistId: PlaylistIdSchema.nullable().optional(),
    privacyStatus: YoutubePrivacyStatusSchema.default("private"),
    publishAt: PublishAtSchema.nullable().optional(),
  })
  .strict()
  .superRefine(validateSchedule);

export type YoutubeUploadCreate = z.output<typeof YoutubeUploadCreateSchema>;

export const YoutubeUploadUpdateSchema = z
  .object({
    accountId: IdSchema.optional(),
    thumbnailId: IdSchema.nullable().optional(),
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(YOUTUBE_TITLE_MAX_LENGTH, `Title must be at most ${YOUTUBE_TITLE_MAX_LENGTH} characters`)
      .optional(),
    description: z
      .string()
      .max(
        YOUTUBE_DESCRIPTION_MAX_LENGTH,
        `Description must be at most ${YOUTUBE_DESCRIPTION_MAX_LENGTH} characters`,
      )
      .optional(),
    tags: TagsSchema.optional(),
    categoryId: YoutubeCategoryIdSchema.optional(),
    playlistId: PlaylistIdSchema.nullable().optional(),
    privacyStatus: YoutubePrivacyStatusSchema.optional(),
    publishAt: PublishAtSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    validateSchedule(value, context);
    const definedFields = Object.values(value).filter((entry) => entry !== undefined);
    if (definedFields.length === 0) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Provide at least one upload field to update",
      });
    }
  });

export type YoutubeUploadUpdate = z.output<typeof YoutubeUploadUpdateSchema>;

/** Explicit manual confirmation required before a reconciliation-pending upload can be retried. */
export const YoutubeUploadReconcileSchema = z
  .object({
    confirmNoVideoCreated: z.literal(true, {
      error: "Confirm that you checked YouTube Studio before retrying this upload",
    }),
  })
  .strict();

export type YoutubeUploadReconcile = z.output<typeof YoutubeUploadReconcileSchema>;
