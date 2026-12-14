import { Injectable, NotFoundException } from "@nestjs/common";
import { canonicalHash, canonicalize, type CameraSequenceSave } from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

@Injectable()
export class CamerasService {
  constructor(private readonly prisma: PrismaService) {}

  private async ensureRace(raceId: string): Promise<{ id: string; projectId: string }> {
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      select: { id: true, projectId: true },
    });
    if (!race) {
      throw new NotFoundException(`Race ${raceId} was not found`);
    }
    return race;
  }

  async get(raceId: string) {
    const sequence = await this.prisma.cameraSequence.findUnique({ where: { raceId } });
    if (!sequence) {
      throw new NotFoundException(`No camera sequence is saved for race ${raceId}`);
    }
    return sequence;
  }

  /**
   * Upserts the single sequence owned by a race. The canonical hash covers the
   * validated config, so an unchanged save is byte-identical on reload.
   */
  async save(raceId: string, input: CameraSequenceSave) {
    const race = await this.ensureRace(raceId);
    const configJson = canonicalize(input.config);
    const configHash = await canonicalHash(input.config);
    return this.prisma.cameraSequence.upsert({
      where: { raceId },
      create: {
        raceId,
        projectId: race.projectId,
        aspect: input.config.aspect,
        configJson,
        configHash,
      },
      update: {
        aspect: input.config.aspect,
        configJson,
        configHash,
      },
    });
  }

  async remove(raceId: string): Promise<{ raceId: string }> {
    await this.ensureRace(raceId);
    const existing = await this.prisma.cameraSequence.findUnique({
      where: { raceId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException(`No camera sequence is saved for race ${raceId}`);
    }
    await this.prisma.cameraSequence.delete({ where: { raceId } });
    return { raceId };
  }
}
