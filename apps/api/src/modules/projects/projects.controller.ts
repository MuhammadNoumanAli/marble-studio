import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import {
  IdSchema,
  ProjectCreateSchema,
  ProjectUpdateSchema,
  type ProjectCreate,
  type ProjectUpdate,
} from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { ProjectsService } from "./projects.service.js";

@Controller("projects")
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list() {
    return this.projects.list();
  }

  @Post()
  create(@Body(new ZodValidationPipe(ProjectCreateSchema)) body: ProjectCreate) {
    return this.projects.create(body);
  }

  @Get(":id")
  get(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.projects.get(id);
  }

  @Patch(":id")
  update(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(ProjectUpdateSchema)) body: ProjectUpdate,
  ) {
    return this.projects.update(id, body);
  }

  @Delete(":id")
  remove(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.projects.remove(id);
  }
}
