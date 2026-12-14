import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
}

export interface RunProcessOptions {
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT = 2 * 1024 * 1024;

/** Runs a short-lived tool and captures bounded stdout/stderr. */
export function runProcess(
  command: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxBytes) {
        stdout.push(chunk);
        stdoutBytes += chunk.byteLength;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes < maxBytes) {
        stderr.push(chunk);
        stderrBytes += chunk.byteLength;
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        signal,
        timedOut,
      });
    });
  });
}

export interface LoggedProcess {
  child: ChildProcessWithoutNullStreams;
  done: Promise<ProcessResult>;
  kill(): Promise<void>;
}

/**
 * Spawns a long-running tool (FFmpeg) while streaming its stderr to the job
 * log. `kill` is idempotent and escalates to SIGKILL after five seconds.
 */
export function spawnLoggedProcess(
  command: string,
  args: readonly string[],
  options: {
    cwd?: string;
    onStderr?: (line: string) => void;
    onStdout?: (line: string) => void;
    maxLineBytes?: number;
  } = {},
): LoggedProcess {
  const child = spawn(command, args, {
    cwd: options.cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const maxLineBytes = options.maxLineBytes ?? 4000;

  const forward = (
    stream: NodeJS.ReadableStream,
    sink: Buffer[],
    onLine: ((line: string) => void) | undefined,
  ): void => {
    let pending = "";
    stream.on("data", (chunk: Buffer) => {
      sink.push(chunk);
      if (!onLine) {
        return;
      }
      pending += chunk.toString("utf8");
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line.length > 0) {
          onLine(line.slice(0, maxLineBytes));
        }
        newline = pending.indexOf("\n");
      }
      if (pending.length > maxLineBytes) {
        onLine(pending.slice(0, maxLineBytes));
        pending = "";
      }
    });
  };
  forward(child.stdout, stdout, options.onStdout);
  forward(child.stderr, stderr, options.onStderr);

  const done = new Promise<ProcessResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        signal,
        timedOut: false,
      });
    });
  });

  let killed = false;
  const kill = async (): Promise<void> => {
    if (killed || child.exitCode !== null) {
      return;
    }
    killed = true;
    child.kill("SIGTERM");
    const timeout = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }, 5000);
    await done.catch(() => undefined);
    clearTimeout(timeout);
  };

  return { child, done, kill };
}
