import { Controller, Delete, Get, Param, Query } from "@nestjs/common";
import { IdSchema } from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { ExportsService } from "./exports.service.js";

@Controller("exports")
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get()
  list(@Query("projectId", new ZodValidationPipe(IdSchema.optional())) projectId?: string) {
    return this.exports.list(projectId || undefined);
  }

  @Delete(":id")
  remove(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.exports.remove(id);
  }
}
