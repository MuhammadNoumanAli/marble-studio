import type { CameraOverlays } from "@marble-studio/shared-types";
import {
  rankLiveBoard,
  type LiveBoardEntry,
  type RaceResult,
  type RaceStanding,
  type SeriesHeatResult,
} from "@marble-studio/race-engine";
import type { CaptureParticipant } from "./protocol.js";

export interface OverlayInfo {
  projectName: string;
  raceName: string;
  result: RaceResult;
  participants: readonly CaptureParticipant[];
  width: number;
  height: number;
  overlays: CameraOverlays;
}

export interface LiveBoard {
  entries: LiveBoardEntry[];
  hidden: ReadonlySet<number>;
  leaderSeedIndex: number | null;
  settled: boolean;
  heat: SeriesHeatResult | null;
}

function activeHeat(result: RaceResult, tick: number): SeriesHeatResult | null {
  const heats = result.series?.heats ?? [];
  if (heats.length === 0) {
    return null;
  }
  let active = heats[0]!;
  for (const heat of heats) {
    if (tick >= heat.startTick) {
      active = heat;
    } else {
      break;
    }
  }
  return active;
}

function offTick(standing: RaceStanding): number | null {
  return standing.finishedTick !== null ? standing.finishedTick : standing.eliminatedTick;
}

/**
 * Canvas overlay compositor. Everything drawn here is part of the captured
 * frame; there are no DOM overlays. The same live-board policy as the replay UI
 * ranks marbles so the recorded leaderboard cannot contradict the standings.
 */
export class OverlayCompositor {
  constructor(private readonly info: OverlayInfo) {}

  evaluate(tick: number, transforms: Float32Array, slotSeedIndex: readonly number[]): LiveBoard {
    const { result } = this.info;
    const heat = activeHeat(result, tick);
    const standings = heat ? heat.standings : result.standings;
    const roster = heat ? new Set(heat.participantIds) : null;

    const yBySeed = new Map<number, number>();
    for (let slot = 0; slot < slotSeedIndex.length; slot += 1) {
      yBySeed.set(slotSeedIndex[slot]!, transforms[slot * 7 + 1]!);
    }

    const entries: LiveBoardEntry[] = standings.map((standing) => ({
      standing,
      y: yBySeed.get(standing.seedIndex) ?? null,
      finished: standing.finishedTick !== null && tick >= standing.finishedTick,
      eliminated: standing.eliminatedTick !== null && tick >= standing.eliminatedTick,
    }));
    const settled = heat ? tick >= heat.endTick : tick >= result.durationTicks;
    const ranked = rankLiveBoard(entries, settled);

    const hidden = new Set<number>();
    for (const standing of result.standings) {
      if (roster && !roster.has(standing.participantId)) {
        hidden.add(standing.seedIndex);
      }
    }
    for (const standing of standings) {
      const off = offTick(standing);
      if (off !== null && tick >= off) {
        hidden.add(standing.seedIndex);
      }
    }

    const leader = ranked.find((entry) => !entry.eliminated);
    return {
      entries: ranked,
      hidden,
      leaderSeedIndex: leader ? leader.standing.seedIndex : null,
      settled,
      heat,
    };
  }

  draw(
    context: CanvasRenderingContext2D,
    tick: number,
    board: LiveBoard,
    shotName: string | null,
  ): void {
    const { width, height, overlays, result } = this.info;
    const scale = Math.min(width / 1280, height / 720);
    const padding = Math.round(26 * scale);
    context.save();
    context.textBaseline = "middle";
    context.textAlign = "left";

    if (overlays.title) {
      this.drawTitle(context, width, padding, scale, board);
    }
    this.drawBadge(context, width, padding, scale, board);
    if (overlays.leaderboard) {
      this.drawLeaderboard(context, tick, padding, scale, board);
    }
    if (overlays.eliminations) {
      this.drawElimination(context, tick, width, height, padding, scale, board);
    }
    this.drawProgress(context, tick, width, height, padding, scale);
    if (shotName) {
      context.globalAlpha = 0.55;
      context.fillStyle = "#cbd7f5";
      context.font = `500 ${Math.round(13 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      context.fillText(shotName.toUpperCase(), padding, height - padding - Math.round(34 * scale));
      context.globalAlpha = 1;
    }

    if (tick < result.raceStartTick) {
      const remaining = Math.max(0, result.raceStartTick - tick);
      const seconds = Math.ceil(remaining / 60);
      const centerX = width / 2;
      const centerY = height / 2;
      context.textAlign = "center";
      context.fillStyle = "rgba(6, 10, 20, 0.55)";
      this.roundRect(
        context,
        centerX - 130 * scale,
        centerY - 70 * scale,
        260 * scale,
        140 * scale,
        18 * scale,
      );
      context.fill();
      context.fillStyle = "#eaf1ff";
      context.font = `800 ${Math.round(56 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      context.fillText(seconds > 0 ? String(seconds) : "GO", centerX, centerY + 6 * scale);
      context.fillStyle = "#8fb0ff";
      context.font = `600 ${Math.round(16 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      context.fillText("GET READY", centerX, centerY - 42 * scale);
      context.textAlign = "left";
    }

    context.restore();
  }

  private drawTitle(
    context: CanvasRenderingContext2D,
    width: number,
    padding: number,
    scale: number,
    board: LiveBoard,
  ): void {
    const { projectName, raceName } = this.info;
    context.font = `700 ${Math.round(32 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    const titleWidth = context.measureText(raceName).width;
    const panelWidth = Math.min(width - padding * 2 - 150 * scale, titleWidth + 36 * scale);
    const panelHeight = 84 * scale;
    context.fillStyle = "rgba(7, 11, 22, 0.72)";
    this.roundRect(context, padding, padding, panelWidth, panelHeight, 12 * scale);
    context.fill();
    context.fillStyle = "#6f8cff";
    context.fillRect(padding, padding, 5 * scale, panelHeight);

    context.fillStyle = "#93a7d8";
    context.font = `600 ${Math.round(13 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    context.fillText(projectName.toUpperCase(), padding + 20 * scale, padding + 24 * scale);
    context.fillStyle = "#f2f6ff";
    context.font = `700 ${Math.round(30 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    context.fillText(
      this.truncate(context, raceName, panelWidth - 34 * scale),
      padding + 20 * scale,
      padding + 56 * scale,
    );

    if (board.heat) {
      context.fillStyle = "#9fb4e6";
      context.font = `600 ${Math.round(12 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      const label = `ROUND ${board.heat.round} · HEAT ${board.heat.heat}${board.heat.bye ? " · BYE" : ""}`;
      context.fillText(label, padding + 20 * scale, padding + 76 * scale);
    }
  }

  private drawBadge(
    context: CanvasRenderingContext2D,
    width: number,
    padding: number,
    scale: number,
    board: LiveBoard,
  ): void {
    const label = board.settled ? "FINAL" : "LIVE";
    const color = board.settled ? "#f3c969" : "#4ade80";
    context.font = `700 ${Math.round(15 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    const widthOf = context.measureText(label).width;
    const boxWidth = widthOf + 44 * scale;
    const x = width - padding - boxWidth;
    context.fillStyle = "rgba(7, 11, 22, 0.72)";
    this.roundRect(context, x, padding, boxWidth, 34 * scale, 17 * scale);
    context.fill();
    context.fillStyle = color;
    context.beginPath();
    context.arc(x + 16 * scale, padding + 17 * scale, 5 * scale, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#eef4ff";
    context.fillText(label, x + 28 * scale, padding + 18 * scale);
  }

  private drawLeaderboard(
    context: CanvasRenderingContext2D,
    tick: number,
    padding: number,
    scale: number,
    board: LiveBoard,
  ): void {
    const rows = board.entries.slice(0, 6);
    if (rows.length === 0) {
      return;
    }
    const rowHeight = 34 * scale;
    const panelWidth = 310 * scale;
    const top = padding + 106 * scale;
    const panelHeight = rows.length * rowHeight + 44 * scale;
    context.fillStyle = "rgba(7, 11, 22, 0.68)";
    this.roundRect(context, padding, top, panelWidth, panelHeight, 12 * scale);
    context.fill();

    context.fillStyle = "#93a7d8";
    context.font = `700 ${Math.round(12 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    context.fillText(
      board.settled ? "FINAL STANDINGS" : "LIVE ORDER",
      padding + 18 * scale,
      top + 18 * scale,
    );

    rows.forEach((entry, index) => {
      const y = top + 44 * scale + index * rowHeight + rowHeight / 2;
      const standing = entry.standing;
      context.fillStyle = index === 0 ? "rgba(122, 162, 255, 0.18)" : "rgba(255, 255, 255, 0.03)";
      context.fillRect(
        padding + 8 * scale,
        y - rowHeight / 2 + 2 * scale,
        panelWidth - 16 * scale,
        rowHeight - 4 * scale,
      );
      context.fillStyle = index === 0 ? "#8fb0ff" : "#7387b8";
      context.font = `700 ${Math.round(15 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      context.fillText(String(index + 1), padding + 20 * scale, y);
      context.fillStyle = standing.colorPrimary;
      context.beginPath();
      context.arc(padding + 44 * scale, y, 6 * scale, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "#eef4ff";
      context.font = `600 ${Math.round(16 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      context.fillText(
        this.truncate(context, standing.displayName, panelWidth - 150 * scale),
        padding + 60 * scale,
        y,
      );
      context.fillStyle = "#93a7d8";
      context.font = `600 ${Math.round(12 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
      const status = entry.finished ? "FIN" : entry.eliminated ? "OUT" : standing.countryCode;
      context.fillText(status, padding + panelWidth - 58 * scale, y);
    });
  }

  private drawElimination(
    context: CanvasRenderingContext2D,
    tick: number,
    width: number,
    height: number,
    padding: number,
    scale: number,
    board: LiveBoard,
  ): void {
    let latest: RaceStanding | null = null;
    for (const entry of board.entries) {
      const standing = entry.standing;
      if (
        standing.eliminatedTick !== null &&
        tick >= standing.eliminatedTick &&
        tick - standing.eliminatedTick <= 120 &&
        (!latest || standing.eliminatedTick > (latest.eliminatedTick ?? -1))
      ) {
        latest = standing;
      }
    }
    if (!latest) {
      return;
    }
    const label = `${latest.displayName.toUpperCase()} ELIMINATED`;
    context.font = `700 ${Math.round(17 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    const textWidth = context.measureText(label).width;
    const boxWidth = textWidth + 48 * scale;
    const x = (width - boxWidth) / 2;
    const y = height - padding - 64 * scale;
    context.fillStyle = "rgba(60, 12, 16, 0.78)";
    this.roundRect(context, x, y, boxWidth, 40 * scale, 10 * scale);
    context.fill();
    context.fillStyle = "#ff9aa4";
    context.fillText(label, x + 24 * scale, y + 21 * scale);
  }

  private drawProgress(
    context: CanvasRenderingContext2D,
    tick: number,
    width: number,
    height: number,
    padding: number,
    scale: number,
  ): void {
    const { result } = this.info;
    const duration = Math.max(1, result.durationTicks);
    const fraction = Math.min(1, Math.max(0, tick / duration));
    const barWidth = width - padding * 2;
    const barHeight = 8 * scale;
    const y = height - padding - barHeight;
    context.fillStyle = "rgba(9, 14, 26, 0.68)";
    this.roundRect(context, padding, y, barWidth, barHeight, barHeight / 2);
    context.fill();
    context.fillStyle = "#6f8cff";
    this.roundRect(
      context,
      padding,
      y,
      Math.max(barHeight, barWidth * fraction),
      barHeight,
      barHeight / 2,
    );
    context.fill();

    const elapsed = tick / 60;
    const total = duration / 60;
    context.fillStyle = "#c5d4f5";
    context.font = `600 ${Math.round(13 * scale)}px "Segoe UI", Inter, Arial, sans-serif`;
    context.textAlign = "right";
    context.fillText(
      `${formatSeconds(elapsed)} / ${formatSeconds(total)}`,
      width - padding,
      y - 13 * scale,
    );
    context.textAlign = "left";
  }

  private truncate(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
    if (context.measureText(text).width <= maxWidth) {
      return text;
    }
    let end = text.length;
    while (end > 1 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
      end -= 1;
    }
    return `${text.slice(0, end)}…`;
  }

  private roundRect(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
  ): void {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + width - r, y);
    context.quadraticCurveTo(x + width, y, x + width, y + r);
    context.lineTo(x + width, y + height - r);
    context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    context.lineTo(x + r, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
  }
}

function formatSeconds(total: number): string {
  const value = Math.max(0, Math.round(total));
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
