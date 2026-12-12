import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";

const API_VERSION = "0.1.0";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async health(): Promise<{
    status: "ok";
    database: "ok";
    apiVersion: string;
    nodeVersion: string;
    uptimeSeconds: number;
    timestamp: string;
  }> {
    try {
      await this.prisma.$queryRawUnsafe("SELECT 1 AS ok");
    } catch {
      throw new ServiceUnavailableException("Database is not reachable");
    }

    return {
      status: "ok",
      database: "ok",
      apiVersion: API_VERSION,
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}
