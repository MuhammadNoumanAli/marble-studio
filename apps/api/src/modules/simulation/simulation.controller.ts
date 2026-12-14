import { Controller, Get, Head, Param, Post, Body, Req, Res, StreamableFile } from "@nestjs/common";
import { IdSchema, RaceSimulateSchema, type RaceSimulate } from "@marble-studio/shared-types";
import type { Request, Response } from "express";
import { serveResolvedFile } from "../../common/http/file-response.js";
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
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile | undefined> {
    const events = await this.simulation.resolveEventsFile(id);
    return serveResolvedFile({ ...events, name: `${id}.events.jsonl` }, request, response, {
      contentType: "application/x-ndjson; charset=utf-8",
      disposition: `attachment; filename="${id}.events.jsonl"`,
      checksumHeader: true,
    });
  }

  @Get("runs/:id/heats")
  listHeats(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.listHeats(id);
  }

  @Get("runs/:id/trace")
  async downloadTrace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile | undefined> {
    const trace = await this.simulation.resolveTrace(id);
    return serveResolvedFile({ ...trace, name: `${id}.mst` }, request, response, {
      contentType: "application/octet-stream",
      checksumHeader: true,
    });
  }

  @Head("runs/:id/trace")
  async headTrace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const trace = await this.simulation.resolveTrace(id);
    serveResolvedFile({ ...trace, name: `${id}.mst` }, request, response, {
      contentType: "application/octet-stream",
      checksumHeader: true,
    });
    response.end();
  }
}
