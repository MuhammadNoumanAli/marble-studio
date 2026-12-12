import { Logger } from "@nestjs/common";
import type { OnGatewayConnection, OnGatewayDisconnect } from "@nestjs/websockets";
import { WebSocketGateway } from "@nestjs/websockets";
import type { Socket } from "socket.io";

@WebSocketGateway({
  namespace: "/events",
  cors: { origin: ["http://localhost:5173", "http://127.0.0.1:5173"] },
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(RealtimeGateway.name);

  handleConnection(client: Socket): void {
    this.logger.log(`Socket connected: ${client.id}`);
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(`Socket disconnected: ${client.id}`);
  }
}
