import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.js";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService) {
    const url = config.getOrThrow<string>("DATABASE_URL");
    super({ adapter: new PrismaBetterSqlite3({ url }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    await this.$queryRawUnsafe("PRAGMA busy_timeout = 5000");
    await this.$executeRawUnsafe("PRAGMA foreign_keys = ON");
    this.logger.log("Prisma connected (SQLite, WAL, foreign keys ON)");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
