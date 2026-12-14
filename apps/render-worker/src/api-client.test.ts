import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./api-client.js";

function jsonResponse(body: unknown, status = 201): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const payload = {
  job: { id: "job-1" },
  run: { id: "run-1" },
  track: { id: "track-1", name: "Smoke", config: {} },
  participants: [],
  camera: null,
  result: {},
};

describe("render worker API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes a payload claim and an empty claim", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient("http://127.0.0.1:4000", "token-token-token-token");

    fetchMock.mockResolvedValueOnce(jsonResponse(payload));
    await expect(client.claim({ workerId: "worker-a", protocolVersion: 1 })).resolves.toStrictEqual(
      payload,
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ job: null }));
    await expect(client.claim({ workerId: "worker-a", protocolVersion: 1 })).resolves.toBeNull();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4000/api/internal/jobs/claim");
    expect((init.headers as Record<string, string>)["x-worker-token"]).toBe(
      "token-token-token-token",
    );
  });

  it("surfaces the API status on rejected claims", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ message: "Unauthorized" }, 401)),
    );
    const client = new ApiClient("http://127.0.0.1:4000", "token-token-token-token");
    await expect(client.claim({ workerId: "worker-a", protocolVersion: 1 })).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Unauthorized",
    });
  });
});
