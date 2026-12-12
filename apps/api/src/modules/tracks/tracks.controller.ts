import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import {
  IdSchema,
  TrackCreateSchema,
  TrackUpdateSchema,
  type TrackCreate,
  type TrackUpdate,
} from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { TracksService } from "./tracks.service.js";

@Controller()
export class TracksController {
  constructor(private readonly tracks: TracksService) {}

  @Get("projects/:projectId/tracks")
  listForProject(@Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string) {
    return this.tracks.listForProject(projectId);
  }

  @Post("projects/:projectId/tracks")
  create(
    @Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string,
    @Body(new ZodValidationPipe(TrackCreateSchema)) body: TrackCreate,
  ) {
    return this.tracks.create(projectId, body);
  }

  @Get("tracks/:id")
  get(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.tracks.get(id);
  }

  @Patch("tracks/:id")
  update(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(TrackUpdateSchema)) body: TrackUpdate,
  ) {
    return this.tracks.update(id, body);
  }

  @Delete("tracks/:id")
  remove(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.tracks.remove(id);
  }
}
