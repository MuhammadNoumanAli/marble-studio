import { Logger } from "@nestjs/common";
import type { OnGatewayConnection, OnGatewayDisconnect } from "@nestjs/websockets";
import { WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";

export interface RenderJobUpdateEvent {
  id: string;
  raceId: string;
  projectId: string;
  status: string;
  stage: string | null;
  progress: number;
  errorMessage: string | null;
}

export interface UploadUpdateEvent {
  id: string;
  accountId: string;
  status: string;
  progress: number;
  youtubeVideoId: string | null;
  errorMessage: string | null;
}

@WebSocketGateway({
  namespace: "/events",
  cors: { origin: ["http://localhost:5173", "http://127.0.0.1:5173"] },
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server!: Server;

  handleConnection(client: Socket): void {
    this.logger.log(`Socket connected: ${client.id}`);
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(`Socket disconnected: ${client.id}`);
  }

  emitJobUpdate(event: RenderJobUpdateEvent): void {
    try {
      this.server?.emit("job.updated", event);
      this.server?.emit("job.progress", {
        id: event.id,
        status: event.status,
        stage: event.stage,
        progress: event.progress,
      });
    } catch (error) {
      // A missing Socket.IO server (tests, early startup) must never fail a
      // database transition that already committed.
      this.logger.warn(
        `Could not emit job update: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  emitUploadUpdate(event: UploadUpdateEvent): void {
    try {
      this.server?.emit("upload.updated", event);
      this.server?.emit("upload.progress", {
        id: event.id,
        accountId: event.accountId,
        status: event.status,
        progress: event.progress,
      });
    } catch (error) {
      // Realtime delivery is best-effort and must not undo a committed state change.
      this.logger.warn(
        `Could not emit upload update: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
