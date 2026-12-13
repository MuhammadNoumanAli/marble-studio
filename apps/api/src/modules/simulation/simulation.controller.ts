import { Controller, Get, Param, Post, Body, Res, StreamableFile } from "@nestjs/common";
import { IdSchema, RaceSimulateSchema, type RaceSimulate } from "@marble-studio/shared-types";
import type { Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { SimulationService } from "./simulation.service.js";

@Controller()
export class SimulationController {
  constructor(private readonly simulation: SimulationService) {}

  @Post("races/:raceId/simulate")
  simulate(
    @Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string,
    @Body(new ZodValidationPipe(RaceSimulateSchema)) body: RaceSimulate,
  ) {
    return this.simulation.simulate(raceId, body);
  }

  @Get("races/:raceId/runs")
  listRuns(@Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string) {
    return this.simulation.listRuns(raceId);
  }

  @Get("runs/:id")
  getRun(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.getRun(id);
  }

  @Get("runs/:id/events")
  getEvents(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.getEvents(id);
  }

  /**
   * Raw MST1 event sidecar. The replay screen downloads this alongside the
   * `.mst` bytes to verify the combined checksum (docs/08 §8.5.6).
   */
  @Get("runs/:id/events/raw")
  async downloadEvents(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const events = await this.simulation.resolveEventsFile(id);
    response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    response.setHeader("Content-Length", String(events.bytes));
    if (events.checksum) {
      response.setHeader("X-Trace-Checksum", events.checksum);
    }
    return new StreamableFile(events.stream());
  }

  @Get("runs/:id/heats")
  listHeats(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.listHeats(id);
  }

  @Get("runs/:id/trace")
  async downloadTrace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const trace = await this.simulation.resolveTrace(id);
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Length", String(trace.bytes));
    if (trace.checksum) {
      response.setHeader("X-Trace-Checksum", trace.checksum);
    }
    return new StreamableFile(trace.stream());
  }
}
