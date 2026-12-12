import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { API_ORIGIN } from "./api";

export type SocketStatus = "connecting" | "connected" | "disconnected";

export function useSocketStatus(): SocketStatus {
  const [status, setStatus] = useState<SocketStatus>("connecting");

  useEffect(() => {
    const socket = io(`${API_ORIGIN}/events`, {
      transports: ["websocket"],
      reconnectionDelayMax: 5000,
    });

    socket.on("connect", () => setStatus("connected"));
    socket.on("disconnect", () => setStatus("disconnected"));
    socket.on("connect_error", () => setStatus("disconnected"));

    return () => {
      socket.disconnect();
    };
  }, []);

  return status;
}
