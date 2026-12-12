import { spawnSync } from "node:child_process";

interface ProbeResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

function run(command: string, args: string[]): ProbeResult {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true });
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message,
  };
}

function firstLine(value: string): string {
  return value.split(/\r?\n/, 1)[0] ?? "";
}

const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH ?? "ffprobe";

const version = run(ffmpeg, ["-hide_banner", "-version"]);
if (!version.ok) {
  console.error(`FFmpeg could not be executed (${ffmpeg}): ${version.error ?? version.stderr}`);
  process.exit(1);
}

const encoders = run(ffmpeg, ["-hide_banner", "-encoders"]);
if (!encoders.ok) {
  console.error(`FFmpeg encoder query failed: ${encoders.error ?? encoders.stderr}`);
  process.exit(1);
}

const encoderLines = encoders.stdout.split(/\r?\n/);
const hasEncoder = (name: string) => encoderLines.some((line) => line.includes(` ${name} `));

const ffprobeVersion = run(ffprobe, ["-version"]);

const report = {
  ffmpeg: {
    command: ffmpeg,
    version: firstLine(version.stdout),
    executables: {
      h264_qsv: hasEncoder("h264_qsv"),
      h264_mf: hasEncoder("h264_mf"),
      libx264: hasEncoder("libx264"),
    },
  },
  ffprobe: {
    command: ffprobe,
    available: ffprobeVersion.ok,
    version: ffprobeVersion.ok ? firstLine(ffprobeVersion.stdout) : null,
  },
};

console.log(JSON.stringify(report, null, 2));

if (!report.ffmpeg.executables.libx264) {
  console.error("No usable H.264 encoder found: libx264 is missing.");
  process.exitCode = 1;
}

if (!report.ffprobe.available) {
  console.warn(
    "ffprobe is not available. Video validation in Phase 7-8 requires it; install the full FFmpeg build before then.",
  );
}
