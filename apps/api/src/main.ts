import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";

async function bootstrap(): Promise<void> {
  // GLB models travel as base64 JSON, so the default 100 kB body limit is far
  // too small. The upload schema still caps the payload at 30 MB of model data.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useBodyParser("json", { limit: "40mb" });
  app.useBodyParser("urlencoded", { limit: "2mb", extended: true });

  const config = app.get(ConfigService);
  const host = config.getOrThrow<string>("API_HOST");
  const port = config.getOrThrow<number>("API_PORT");
  const webOrigin = config.getOrThrow<string>("WEB_ORIGIN");

  app.setGlobalPrefix("api");
  app.enableCors({
    origin: Array.from(new Set([webOrigin, webOrigin.replace("localhost", "127.0.0.1")])),
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "x-render-token", "x-worker-token", "Range", "If-Range"],
    exposedHeaders: [
      "Content-Range",
      "Accept-Ranges",
      "Content-Length",
      "Content-Disposition",
      "ETag",
      "X-Thumbnail-Checksum",
    ],
  });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  await app.listen(port, host);
  Logger.log(`Marble Studio API listening on http://${host}:${port}/api`, "Bootstrap");
}

bootstrap().catch((error: unknown) => {
  Logger.error(
    "API failed to start",
    error instanceof Error ? error.stack : String(error),
    "Bootstrap",
  );
  process.exitCode = 1;
});
