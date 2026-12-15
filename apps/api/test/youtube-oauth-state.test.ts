import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { YoutubeService } from "../src/modules/youtube/youtube.service.js";
import type { GoogleYoutubeClient } from "../src/modules/youtube/google-youtube.client.js";
import type { RealtimeGateway } from "../src/modules/realtime/realtime.gateway.js";

const KEY = Buffer.alloc(32, 3).toString("base64");

function makeService() {
  const config = {
    getOrThrow: (key: string) =>
      key === "STORAGE_ROOT" ? "/tmp/youtube-oauth-state-test" : "http://localhost:5173",
    get: (key: string) => (key === "TOKEN_ENCRYPTION_KEY" ? KEY : undefined),
  } as unknown as ConfigService;
  const exchangeAuthorizationCode = vi.fn();
  const fetchChannel = vi.fn();
  const client = {
    isOAuthConfigured: () => true,
    buildAuthorizationUrl: (input: { state: string; codeChallenge: string }) =>
      `https://auth.example.test/o/oauth2/auth?state=${encodeURIComponent(input.state)}&code_challenge=${input.codeChallenge}&code_challenge_method=S256`,
    exchangeAuthorizationCode,
    fetchChannel,
  } as unknown as GoogleYoutubeClient;
  const prisma = {} as never;
  const realtime = { emitUploadUpdate: vi.fn() } as unknown as RealtimeGateway;
  const service = new YoutubeService(prisma, config, client, realtime);
  return { service, exchangeAuthorizationCode, fetchChannel };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("YouTube OAuth state lifecycle", () => {
  it("distinguishes expired state from unknown state and keeps state single-use", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T00:00:00.000Z"));
    const { service, exchangeAuthorizationCode } = makeService();
    const first = service.connect();
    expect(first.expiresAt).toBe(new Date(Date.parse("2026-12-16T00:10:00.000Z")).toISOString());
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    const expired = new URL(
      await service.handleOAuthCallback({ code: "fake", state: first.state }),
    );
    expect(expired.searchParams.get("error")).toBe("expired_state");
    expect(exchangeAuthorizationCode).not.toHaveBeenCalled();

    const replay = new URL(await service.handleOAuthCallback({ code: "fake", state: first.state }));
    expect(replay.searchParams.get("error")).toBe("invalid_state");

    const unknown = new URL(
      await service.handleOAuthCallback({ code: "fake", state: "unknown-state" }),
    );
    expect(unknown.searchParams.get("error")).toBe("invalid_state");
    expect(exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it("consumes state when authorization is denied and rejects replayed callbacks", async () => {
    const { service, exchangeAuthorizationCode } = makeService();
    const deniedFlow = service.connect();
    const denied = new URL(
      await service.handleOAuthCallback({
        error: "access_denied",
        state: deniedFlow.state,
      }),
    );
    expect(denied.origin).toBe("http://localhost:5173");
    expect(denied.pathname).toBe("/youtube");
    expect(denied.searchParams.get("error")).toBe("access_denied");
    const replay = new URL(
      await service.handleOAuthCallback({ code: "fake", state: deniedFlow.state }),
    );
    expect(replay.searchParams.get("error")).toBe("invalid_state");
    expect(exchangeAuthorizationCode).not.toHaveBeenCalled();

    const missingState = new URL(await service.handleOAuthCallback({ code: "fake" }));
    expect(missingState.searchParams.get("error")).toBe("invalid_state");
  });
});
