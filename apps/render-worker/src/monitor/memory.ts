import os from "node:os";
import { runProcess } from "../process.js";

const MB = 1024 * 1024;

export interface MemoryThresholds {
  nodeWarnMb: number;
  nodeAbortMb: number;
  chromiumWarnMb: number;
  chromiumAbortMb: number;
  ffmpegWarnMb: number;
  ffmpegAbortMb: number;
  systemWarnMb: number;
  systemMinFreeMb: number;
}

export const DEFAULT_MEMORY_THRESHOLDS: MemoryThresholds = {
  nodeWarnMb: 512,
  nodeAbortMb: 1024,
  chromiumWarnMb: 1500,
  chromiumAbortMb: 2048,
  ffmpegWarnMb: 400,
  ffmpegAbortMb: 700,
  systemWarnMb: 2048,
  systemMinFreeMb: 1536,
};

export interface MemorySample {
  at: string;
  nodeRssMb: number;
  nodeHeapMb: number;
  jsHeapMb: number | null;
  chromiumTreeMb: number | null;
  ffmpegMb: number | null;
  systemFreeMb: number;
  systemTotalMb: number;
  warnings: string[];
  processQueryFailed: boolean;
}

interface WindowsProcessRow {
  ProcessId: number;
  ParentProcessId: number;
  WorkingSetSize: number | string;
}

interface ProcessTable {
  byPid: Map<number, WindowsProcessRow>;
  children: Map<number, number[]>;
}

async function readWindowsProcessTable(): Promise<ProcessTable | null> {
  if (process.platform !== "win32") {
    return null;
  }
  const script =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress";
  const result = await runProcess(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { timeoutMs: 3000, maxOutputBytes: 16 * MB },
  ).catch(() => null);
  if (!result || result.code !== 0 || result.stdout.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as WindowsProcessRow[];
  const byPid = new Map<number, WindowsProcessRow>();
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const pid = Number(row.ProcessId);
    if (!Number.isFinite(pid)) {
      continue;
    }
    byPid.set(pid, row);
    const parent = Number(row.ParentProcessId);
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
  }
  return { byPid, children };
}

function workingSetBytes(row: WindowsProcessRow | undefined): number {
  if (!row) {
    return 0;
  }
  const value = Number(row.WorkingSetSize);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function treeWorkingSet(table: ProcessTable, rootPid: number | null): number | null {
  if (!rootPid || !table.byPid.has(rootPid)) {
    return null;
  }
  let total = 0;
  const stack = [rootPid];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) {
      continue;
    }
    seen.add(pid);
    total += workingSetBytes(table.byPid.get(pid));
    for (const child of table.children.get(pid) ?? []) {
      stack.push(child);
    }
  }
  return total;
}

function toMb(bytes: number | null): number | null {
  return bytes === null ? null : Math.round((bytes / MB) * 10) / 10;
}

/**
 * Samples the Node worker, Chromium tree, FFmpeg and system memory without
 * treating Node RSS as a proxy for the browser (docs/08 §8.9). A single spike
 * is logged; three consecutive aborts stop the job.
 */
export class MemoryMonitor {
  private consecutiveAborts = 0;
  private consecutiveQueryFailures = 0;

  constructor(
    private readonly options: {
      thresholds?: MemoryThresholds;
      getPids: () => { chromium: number | null; ffmpeg: number | null };
      getJsHeapBytes: () => Promise<number | null>;
      log: (line: string) => void;
    },
  ) {}

  private thresholds(): MemoryThresholds {
    return this.options.thresholds ?? DEFAULT_MEMORY_THRESHOLDS;
  }

  async sample(): Promise<{ sample: MemorySample; abort: boolean }> {
    const usage = process.memoryUsage();
    const { chromium, ffmpeg } = this.options.getPids();
    const [table, jsHeap] = await Promise.all([
      readWindowsProcessTable(),
      this.options.getJsHeapBytes().catch(() => null),
    ]);
    const chromiumTree = table ? treeWorkingSet(table, chromium) : null;
    const ffmpegTree = table ? treeWorkingSet(table, ffmpeg) : null;
    const processQueryFailed = table === null;
    if (processQueryFailed) {
      this.consecutiveQueryFailures += 1;
    } else {
      this.consecutiveQueryFailures = 0;
    }

    const thresholds = this.thresholds();
    const nodeRssMb = toMb(usage.rss) ?? 0;
    const nodeHeapMb = toMb(usage.heapUsed) ?? 0;
    const chromiumTreeMb = toMb(chromiumTree);
    const ffmpegMb = toMb(ffmpegTree);
    const systemFreeMb = toMb(os.freemem()) ?? 0;
    const systemTotalMb = toMb(os.totalmem()) ?? 0;

    const warnings: string[] = [];
    let aboveAbort = false;
    if (nodeRssMb >= thresholds.nodeAbortMb) {
      aboveAbort = true;
      warnings.push(`node RSS ${nodeRssMb} MB ≥ ${thresholds.nodeAbortMb} MB`);
    } else if (nodeRssMb >= thresholds.nodeWarnMb) {
      warnings.push(`node RSS ${nodeRssMb} MB ≥ ${thresholds.nodeWarnMb} MB`);
    }
    if (chromiumTreeMb !== null) {
      if (chromiumTreeMb >= thresholds.chromiumAbortMb) {
        aboveAbort = true;
        warnings.push(`Chromium ${chromiumTreeMb} MB ≥ ${thresholds.chromiumAbortMb} MB`);
      } else if (chromiumTreeMb >= thresholds.chromiumWarnMb) {
        warnings.push(`Chromium ${chromiumTreeMb} MB ≥ ${thresholds.chromiumWarnMb} MB`);
      }
    }
    if (ffmpegMb !== null) {
      if (ffmpegMb >= thresholds.ffmpegAbortMb) {
        aboveAbort = true;
        warnings.push(`FFmpeg ${ffmpegMb} MB ≥ ${thresholds.ffmpegAbortMb} MB`);
      } else if (ffmpegMb >= thresholds.ffmpegWarnMb) {
        warnings.push(`FFmpeg ${ffmpegMb} MB ≥ ${thresholds.ffmpegWarnMb} MB`);
      }
    }
    if (systemFreeMb > 0 && systemFreeMb < thresholds.systemMinFreeMb) {
      warnings.push(`system free ${systemFreeMb} MB < ${thresholds.systemMinFreeMb} MB`);
    } else if (systemFreeMb > 0 && systemFreeMb < thresholds.systemWarnMb) {
      warnings.push(`system free ${systemFreeMb} MB < ${thresholds.systemWarnMb} MB`);
    }
    if (this.consecutiveQueryFailures >= 3) {
      warnings.push("process memory query has failed three times");
    }

    this.consecutiveAborts = aboveAbort ? this.consecutiveAborts + 1 : 0;
    const systemLow = systemFreeMb > 0 && systemFreeMb < thresholds.systemMinFreeMb;
    const abort = systemLow || this.consecutiveAborts >= 3;

    const sample: MemorySample = {
      at: new Date().toISOString(),
      nodeRssMb,
      nodeHeapMb,
      jsHeapMb: toMb(jsHeap),
      chromiumTreeMb,
      ffmpegMb,
      systemFreeMb,
      systemTotalMb,
      warnings,
      processQueryFailed,
    };
    if (warnings.length > 0) {
      this.options.log(`Memory: ${warnings.join("; ")}`);
    } else {
      this.options.log(
        `Memory: node ${nodeRssMb} MB, chromium ${chromiumTreeMb ?? "?"} MB, ffmpeg ${ffmpegMb ?? "?"} MB, jsHeap ${sample.jsHeapMb ?? "?"} MB, system free ${systemFreeMb} MB`,
      );
    }
    return { sample, abort };
  }
}
