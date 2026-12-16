import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { GoogleYoutubeClient } from "../src/modules/youtube/google-youtube.client.js";
import {
  GoogleApiError,
  GoogleCompletionError,
  GoogleNetworkError,
  GoogleProtocolError,
} from "../src/modules/youtube/google-errors.js";

const VALUES: Record<string, string | number> = {
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_REDIRECT_URI: "http://localhost/api/youtube/oauth/callback",
  GOOGLE_AUTH_URL: "https://auth.example.test/o/oauth2/auth",
  GOOGLE_TOKEN_URL: "https://token.example.test/token",
  GOOGLE_REVOKE_URL: "https://revoke.example.test/revoke",
  GOOGLE_YOUTUBE_API_URL: "https://api.example.test/youtube/v3",
  GOOGLE_YOUTUBE_UPLOAD_URL: "https://upload.example.test/upload/youtube/v3",
  YOUTUBE_REQUEST_TIMEOUT_MS: 5000,
};

function makeClient(): GoogleYoutubeClient {
  const config = {
    get: (key: string) => VALUES[key],
  } as unknown as ConfigService;
  return new GoogleYoutubeClient(config);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GoogleYoutubeClient resumable protocol handling", () => {
  it("reports committed offsets from 308 Range headers", async () => {
    const fetchMock = vi.fn(async () =>
      Promise.resolve(new Response(null, { status: 308, headers: { Range: "bytes=0-99" } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    const result = await client.uploadChunk({
      accessToken: "access-token",
      sessionUri: "https://upload.example.test/session/1",
      chunk: Buffer.alloc(50, 1),
      start: 0,
      totalBytes: 200,
    });
    expect(result).toEqual({ done: false, nextOffset: 100 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://upload.example.test/session/1");
    expect((init.headers as Record<string, string>)["Content-Range"]).toBe("bytes 0-49/200");
  });

  it("does not skip uncommitted bytes when a 308 response omits Range", async () => {
    const fetchMock = vi.fn(async () => Promise.resolve(new Response(null, { status: 308 })));
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    const result = await client.uploadChunk({
      accessToken: "access-token",
      sessionUri: "https://upload.example.test/session/1",
      chunk: Buffer.alloc(50, 1),
      start: 50,
      totalBytes: 200,
    });
    expect(result).toEqual({ done: false, nextOffset: 50 });
  });

  it("queries upload status and handles both Range and missing Range", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 308, headers: { Range: "bytes=0-199" } }),
    );
    const withRange = await client.queryUploadStatus({
      accessToken: "access-token",
      sessionUri: "https://upload.example.test/session/1",
      totalBytes: 200,
    });
    expect(withRange).toEqual({ done: false, nextOffset: 200 });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 308 }));
    const withoutRange = await client.queryUploadStatus({
      accessToken: "access-token",
      sessionUri: "https://upload.example.test/session/1",
      totalBytes: 200,
    });
    expect(withoutRange).toEqual({ done: false, nextOffset: 0 });
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://upload.example.test/session/1");
    expect((init.headers as Record<string, string>)["Content-Range"]).toBe("bytes */200");
  });

  it("rejects invalid or missing resumable session URLs safely", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 200, headers: { Location: "http://[invalid-session" } }),
    );
    await expect(
      client.createResumableUpload({
        accessToken: "access-token",
        metadata: {
          title: "Title",
          description: "",
          tags: [],
          categoryId: "24",
          privacyStatus: "private",
          publishAt: null,
        },
        totalBytes: 100,
        contentType: "video/mp4",
      }),
    ).rejects.toThrow(
      new GoogleNetworkError("YouTube returned an invalid resumable upload session URL."),
    );

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(
      client.createResumableUpload({
        accessToken: "access-token",
        metadata: {
          title: "Title",
          description: "",
          tags: [],
          categoryId: "24",
          privacyStatus: "private",
          publishAt: null,
        },
        totalBytes: 100,
        contentType: "video/mp4",
      }),
    ).rejects.toThrow(/did not return a resumable upload session URL/);
  });

  it("rejects malformed Range headers, out-of-bounds offsets and missing completion ids", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    const sessionUri = "https://upload.example.test/session/1";

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 308, headers: { Range: "bytes=not-a-range" } }),
    );
    const malformed = await client
      .uploadChunk({
        accessToken: "access-token",
        sessionUri,
        chunk: Buffer.alloc(100),
        start: 0,
        totalBytes: 200,
      })
      .catch((caught: unknown) => caught);
    expect(malformed).toBeInstanceOf(GoogleProtocolError);
    expect((malformed as Error).message).toMatch(/malformed resumable upload Range/i);

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 308, headers: { Range: "bytes=0-200" } }),
    );
    const beyondEnd = await client
      .queryUploadStatus({ accessToken: "access-token", sessionUri, totalBytes: 200 })
      .catch((caught: unknown) => caught);
    expect(beyondEnd).toBeInstanceOf(GoogleProtocolError);
    expect((beyondEnd as Error).message).toMatch(/beyond the end/i);

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 308, headers: { Range: "bytes=0-99999999999999999999999" } }),
    );
    const badOffset = await client
      .queryUploadStatus({ accessToken: "access-token", sessionUri, totalBytes: 200000 })
      .catch((caught: unknown) => caught);
    expect(badOffset instanceof GoogleProtocolError || badOffset instanceof RangeError).toBe(true);

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const noId = await client
      .queryUploadStatus({ accessToken: "access-token", sessionUri, totalBytes: 200 })
      .catch((caught: unknown) => caught);
    expect(noId).toBeInstanceOf(GoogleCompletionError);
    expect((noId as Error).message).toMatch(/without returning a video id/);
  });

  it("normalizes relative Location headers and reports malformed completion responses", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 200, headers: { Location: "/upload/session/abc" } }),
    );
    const sessionUri = await client.createResumableUpload({
      accessToken: "access-token",
      metadata: {
        title: "Title",
        description: "",
        tags: ["one"],
        categoryId: "24",
        privacyStatus: "private",
        publishAt: "2027-01-01T00:00:00.000Z",
      },
      totalBytes: 100,
      contentType: "video/mp4",
    });
    expect(sessionUri).toBe("https://upload.example.test/upload/session/abc");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as {
      snippet: { title: string; tags?: string[] };
      status: { privacyStatus: string; publishAt?: string };
    };
    expect(body.snippet.tags).toEqual(["one"]);
    expect(body.status).toMatchObject({
      privacyStatus: "private",
      publishAt: "2027-01-01T00:00:00.000Z",
    });

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await expect(
      client.uploadChunk({
        accessToken: "access-token",
        sessionUri,
        chunk: Buffer.alloc(10),
        start: 0,
        totalBytes: 10,
      }),
    ).rejects.toThrow(/without returning a video id/);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { message: "Rate limit", errors: [{ reason: "rateLimitExceeded" }] },
        }),
        { status: 429 },
      ),
    );
    const error = await client
      .uploadChunk({
        accessToken: "access-token",
        sessionUri,
        chunk: Buffer.alloc(10),
        start: 0,
        totalBytes: 10,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleApiError);
    expect((error as GoogleApiError).retryable).toBe(true);
    expect((error as GoogleApiError).category).toBe("rate_limit");
  });

  it("checks playlist membership and rejects malformed list responses", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              snippet: {
                playlistId: "PL_1",
                resourceId: { kind: "youtube#video", videoId: "vid-1" },
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    expect(
      await client.playlistContainsVideo({
        accessToken: "access-token",
        playlistId: "PL_1",
        videoId: "vid-1",
      }),
    ).toBe(true);
    const [requestUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(requestUrl);
    expect(parsed.origin).toBe("https://api.example.test");
    expect(parsed.pathname).toBe("/youtube/v3/playlistItems");
    expect(parsed.searchParams.get("part")).toBe("snippet");
    expect(parsed.searchParams.get("playlistId")).toBe("PL_1");
    expect(parsed.searchParams.get("videoId")).toBe("vid-1");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-token");

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(
      await client.playlistContainsVideo({
        accessToken: "access-token",
        playlistId: "PL_1",
        videoId: "vid-1",
      }),
    ).toBe(false);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: "not-an-array" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await expect(
      client.playlistContainsVideo({
        accessToken: "access-token",
        playlistId: "PL_1",
        videoId: "vid-1",
      }),
    ).rejects.toThrow(GoogleProtocolError);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { message: "Forbidden", errors: [{ reason: "forbidden" }] },
        }),
        { status: 403 },
      ),
    );
    const error = await client
      .playlistContainsVideo({
        accessToken: "access-token",
        playlistId: "PL_1",
        videoId: "vid-1",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleApiError);
    expect((error as GoogleApiError).retryable).toBe(false);
  });
});
