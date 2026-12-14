import { Body, Controller, Delete, Get, Param, Put } from "@nestjs/common";
import {
  CameraSequenceSaveSchema,
  IdSchema,
  type CameraSequenceSave,
} from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { CamerasService } from "./cameras.service.js";

@Controller()
export class CamerasController {
  constructor(private readonly cameras: CamerasService) {}

  @Get("races/:raceId/camera")
  get(@Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string) {
    return this.cameras.get(raceId);
  }

  @Put("races/:raceId/camera")
  save(
    @Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string,
    @Body(new ZodValidationPipe(CameraSequenceSaveSchema)) body: CameraSequenceSave,
  ) {
    return this.cameras.save(raceId, body);
  }

  @Delete("races/:raceId/camera")
  remove(@Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string) {
    return this.cameras.remove(raceId);
  }
}
