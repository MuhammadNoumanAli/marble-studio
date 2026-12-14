import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { RenderWorkerStatus } from "@marble-studio/shared-types";
import type { ApiClient } from "./api-client.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_VALUE: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogSink {
  log(line: string): void;
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export class WorkerLogger implements LogSink {
  private readonly level: LogLevel;

  constructor(
    private readonly scope: string,
    private readonly options: { level?: LogLevel; filePath?: string } = {},
  ) {
    this.level = options.level ?? "info";
  }

  private write(level: LogLevel, message: string): void {
    if (LEVEL_VALUE[level] < LEVEL_VALUE[this.level]) {
      return;
    }
    const line = `${new Date().toISOString()} ${level.toUpperCase()} [${this.scope}] ${message}`;
    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
    if (this.options.filePath) {
      void appendFile(this.options.filePath, `${line}\n`, "utf8").catch(() => undefined);
    }
  }

  debug(message: string): void {
    this.write("debug", message);
  }

  info(message: string): void {
    this.write("info", message);
  }

  warn(message: string): void {
    this.write("warn", message);
  }

  error(message: string): void {
    this.write("error", message);
  }

  log(line: string): void {
    this.write("info", line);
  }
}

/**
 * Job logger mirrors lines to the API log endpoint. Forwarding is best-effort:
 * a missing API must never abort a render that is otherwise healthy.
 */
export class JobLogger implements LogSink {
  private readonly queue: string[] = [];
  private flushing = false;
  private stopped = false;

  constructor(
    private readonly api: ApiClient,
    private readonly jobId: string,
    private readonly workerId: string,
    private readonly filePath: string,
    private readonly consoleSink: LogSink,
  ) {}

  static async create(
    api: ApiClient,
    jobId: string,
    workerId: string,
    rendersRoot: string,
    consoleSink: LogSink,
  ): Promise<JobLogger> {
    const filePath = path.join(rendersRoot, jobId, "worker.log");
    await mkdir(path.dirname(filePath), { recursive: true });
    return new JobLogger(api, jobId, workerId, filePath, consoleSink);
  }

  log(line: string): void {
    const stamped = `${new Date().toISOString()} ${line}`;
    void appendFile(this.filePath, `${stamped}\n`, "utf8").catch(() => undefined);
    this.consoleSink.log(line);
    if (this.stopped) {
      return;
    }
    this.queue.push(stamped);
    if (this.queue.length > 500) {
      this.queue.splice(0, this.queue.length - 500);
    }
    void this.flush();
  }

  debug(message: string): void {
    this.log(`DEBUG ${message}`);
  }

  info(message: string): void {
    this.log(`INFO ${message}`);
  }

  warn(message: string): void {
    this.log(`WARN ${message}`);
  }

  error(message: string): void {
    this.log(`ERROR ${message}`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const line = this.queue.shift()!;
        await this.api.log(this.jobId, { workerId: this.workerId, line }).catch(() => undefined);
      }
    } finally {
      this.flushing = false;
    }
  }
}

export type { RenderWorkerStatus };
