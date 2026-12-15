import { Module } from "@nestjs/common";
import { RealtimeModule } from "../realtime/realtime.module.js";
import { GoogleYoutubeClient } from "./google-youtube.client.js";
import { YoutubeController } from "./youtube.controller.js";
import { YoutubeService } from "./youtube.service.js";

@Module({
  imports: [RealtimeModule],
  controllers: [YoutubeController],
  providers: [GoogleYoutubeClient, YoutubeService],
})
export class YoutubeModule {}
