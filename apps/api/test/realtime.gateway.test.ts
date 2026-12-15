import { describe, expect, it, vi } from "vitest";
import {
  RealtimeGateway,
  type UploadUpdateEvent,
} from "../src/modules/realtime/realtime.gateway.js";

const EVENT: UploadUpdateEvent = {
  id: "upload-1",
  accountId: "account-1",
  status: "UPLOADING",
  progress: 42,
  youtubeVideoId: null,
  errorMessage: null,
};

describe("RealtimeGateway upload events", () => {
  it("emits upload.updated and upload.progress with accountId and no credential fields", () => {
    const emit = vi.fn();
    const gateway = new RealtimeGateway();
    (gateway as unknown as { server: { emit: typeof emit } }).server = { emit };
    gateway.emitUploadUpdate(EVENT);
    expect(emit).toHaveBeenCalledWith("upload.updated", EVENT);
    expect(emit).toHaveBeenCalledWith("upload.progress", {
      id: "upload-1",
      accountId: "account-1",
      status: "UPLOADING",
      progress: 42,
    });
    const payload = JSON.stringify(emit.mock.calls);
    expect(payload).not.toMatch(/accessToken|refreshToken|Bearer|encryption/i);
  });

  it("never throws when the Socket.IO server is not ready", () => {
    const gateway = new RealtimeGateway();
    expect(() => gateway.emitUploadUpdate(EVENT)).not.toThrow();
  });
});
