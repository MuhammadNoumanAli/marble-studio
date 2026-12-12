import { Controller, Get } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

@Controller("settings")
export class SettingsController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  getSettings(): {
    api: { host: string; port: number; webOrigin: string; logLevel: string };
    storage: { root: string };
    ffmpeg: { pathConfigured: boolean; encoderPreference: string };
    worker: { tokenConfigured: boolean };
    security: { tokenEncryptionKeyConfigured: boolean };
    nodeVersion: string;
  } {
    return {
      api: {
        host: this.config.getOrThrow<string>("API_HOST"),
        port: this.config.getOrThrow<number>("API_PORT"),
        webOrigin: this.config.getOrThrow<string>("WEB_ORIGIN"),
        logLevel: this.config.getOrThrow<string>("LOG_LEVEL"),
      },
      storage: {
        root: this.config.getOrThrow<string>("STORAGE_ROOT"),
      },
      ffmpeg: {
        pathConfigured: Boolean(this.config.get<string>("FFMPEG_PATH")),
        encoderPreference: this.config.getOrThrow<string>("FFMPEG_ENCODER"),
      },
      worker: {
        tokenConfigured: Boolean(this.config.get<string>("WORKER_API_TOKEN")),
      },
      security: {
        tokenEncryptionKeyConfigured: Boolean(this.config.get<string>("TOKEN_ENCRYPTION_KEY")),
      },
      nodeVersion: process.version,
    };
  }
}
