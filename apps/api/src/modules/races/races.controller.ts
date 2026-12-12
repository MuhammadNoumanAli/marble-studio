import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import {
  IdSchema,
  RaceCreateSchema,
  RaceUpdateSchema,
  type RaceCreate,
  type RaceUpdate,
} from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { RacesService } from "./races.service.js";

@Controller()
export class RacesController {
  constructor(private readonly races: RacesService) {}

  @Get("projects/:projectId/races")
  listForProject(@Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string) {
    return this.races.listForProject(projectId);
  }

  @Post("projects/:projectId/races")
  create(
    @Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string,
    @Body(new ZodValidationPipe(RaceCreateSchema)) body: RaceCreate,
  ) {
    return this.races.create(projectId, body);
  }

  @Get("races/:id")
  get(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.races.get(id);
  }

  @Patch("races/:id")
  update(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(RaceUpdateSchema)) body: RaceUpdate,
  ) {
    return this.races.update(id, body);
  }

  @Delete("races/:id")
  remove(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.races.remove(id);
  }
}
