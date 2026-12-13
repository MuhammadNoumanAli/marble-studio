import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import {
  IdSchema,
  RaceCreateSchema,
  RaceParticipantsReplaceSchema,
  RaceUpdateSchema,
  type RaceCreate,
  type RaceParticipantsReplace,
  type RaceUpdate,
} from "@marble-studio/shared-types";
import { getRaceTemplate, listRaceTemplates } from "@marble-studio/race-engine";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { RacesService } from "./races.service.js";

@Controller()
export class RacesController {
  constructor(private readonly races: RacesService) {}

  @Get("race-templates")
  listTemplates() {
    return listRaceTemplates();
  }

  @Get("race-templates/:key")
  getTemplate(@Param("key") key: string) {
    const template = getRaceTemplate(key);
    if (!template) {
      throw new NotFoundException(`Race template "${key}" was not found`);
    }
    return template;
  }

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

  @Get("races/:raceId/participants")
  listParticipants(@Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string) {
    return this.races.listParticipants(raceId);
  }

  @Put("races/:raceId/participants")
  replaceParticipants(
    @Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string,
    @Body(new ZodValidationPipe(RaceParticipantsReplaceSchema)) body: RaceParticipantsReplace,
  ) {
    return this.races.replaceParticipants(raceId, body);
  }
}
