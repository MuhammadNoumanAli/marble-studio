import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  const config = app.get(ConfigService);
  const host = config.getOrThrow<string>("API_HOST");
  const port = config.getOrThrow<number>("API_PORT");
  const webOrigin = config.getOrThrow<string>("WEB_ORIGIN");

  app.setGlobalPrefix("api");
  app.enableCors({
    origin: Array.from(new Set([webOrigin, webOrigin.replace("localhost", "127.0.0.1")])),
    credentials: true,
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
