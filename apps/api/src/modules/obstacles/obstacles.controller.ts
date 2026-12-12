import { Controller, Get, Query } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { PrismaService } from "../../prisma/prisma.service.js";

const ObstacleQuerySchema = z.object({
  category: z.enum(["ROTATING", "MOVING", "STATIC", "HAZARD"]).optional(),
});

@Controller("obstacles")
export class ObstaclesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@Query(new ZodValidationPipe(ObstacleQuerySchema)) query: { category?: string }) {
    return this.prisma.obstacle.findMany({
      where: query.category ? { category: query.category } : undefined,
      orderBy: [{ category: "asc" }, { name: "asc" }],
    });
  }
}
