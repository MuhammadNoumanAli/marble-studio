/**
 * Synthesises the licensed audio catalog into `assets/audio/`.
 *
 * Every track is procedural (no third-party recordings), rendered as 48 kHz
 * stereo 16-bit PCM WAV and declared CC0-1.0 in the manifest so the licensing
 * gate in the audio manager can verify each asset (docs/05 §K, docs/02 §2.6).
 * The web app serves `assets/` and the API/worker locate the manifest at
 * `assets/audio/manifest.json`.
 *
 * Run: pnpm gen:audio
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AudioManifestSchema } from "../packages/shared-types/src/schemas/audio.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = join(ROOT, "assets", "audio");
const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const TWO_PI = Math.PI * 2;

interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
}

interface AssetSpec {
  id: string;
  name: string;
  kind: "music" | "sfx";
  category: string;
  durationSec: number;
  render: (durationSec: number) => StereoBuffer;
}

function createBuffer(durationSec: number): StereoBuffer {
  const length = Math.round(durationSec * SAMPLE_RATE);
  return { left: new Float32Array(length), right: new Float32Array(length) };
}

function noteHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Band-limited-ish triangle in [-1, 1]. */
function triangle(phase: number): number {
  const wrapped = phase - Math.floor(phase + 0.5);
  return 4 * Math.abs(wrapped) - 1;
}

function softLimit(value: number, drive = 1.15): number {
  return Math.tanh(value * drive) / Math.tanh(drive);
}

function applyEdgeFade(buffer: StereoBuffer, fadeSec: number): void {
  const frames = Math.max(1, Math.round(fadeSec * SAMPLE_RATE));
  const length = buffer.left.length;
  for (let i = 0; i < Math.min(frames, length); i += 1) {
    const gain = i / frames;
    buffer.left[i] = buffer.left[i]! * gain;
    buffer.right[i] = buffer.right[i]! * gain;
  }
  for (let i = 0; i < Math.min(frames, length); i += 1) {
    const gain = i / frames;
    const index = length - 1 - i;
    buffer.left[index] = buffer.left[index]! * gain;
    buffer.right[index] = buffer.right[index]! * gain;
  }
}

function normalize(buffer: StereoBuffer, peak: number): void {
  let max = 0;
  for (let i = 0; i < buffer.left.length; i += 1) {
    max = Math.max(max, Math.abs(buffer.left[i]!), Math.abs(buffer.right[i]!));
  }
  if (max === 0) {
    return;
  }
  const scale = peak / max;
  for (let i = 0; i < buffer.left.length; i += 1) {
    buffer.left[i] = buffer.left[i]! * scale;
    buffer.right[i] = buffer.right[i]! * scale;
  }
}

interface MusicOptions {
  durationSec: number;
  bpm: number;
  /** Chord tones per bar, as MIDI note numbers. */
  progression: number[][];
  /** Melodic arpeggio offsets (scale degrees as MIDI notes) per 8th step. */
  arpeggio: number[];
  padGain: number;
  bassGain: number;
  leadGain: number;
  pulse: boolean;
}

function renderMusic(options: MusicOptions): StereoBuffer {
  const { durationSec, bpm, progression, arpeggio, padGain, bassGain, leadGain, pulse } = options;
  const buffer = createBuffer(durationSec);
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const eighthSec = beatSec / 2;
  const length = buffer.left.length;
  const chordAt = (time: number): number[] =>
    progression[Math.floor(time / barSec) % progression.length]!;
  const bassRootAt = (time: number): number => {
    const chord = chordAt(time);
    return chord[0]! - 12;
  };

  for (let i = 0; i < length; i += 1) {
    const time = i / SAMPLE_RATE;
    const chord = chordAt(time);
    const barTime = time % barSec;
    // Pad fades in over the first 80 ms of every bar to mask transitions.
    const barGain = Math.min(1, barTime / 0.08) * Math.min(1, (barSec - barTime) / 0.08);
    let left = 0;
    let right = 0;
    for (let n = 0; n < chord.length; n += 1) {
      const midi = chord[n]!;
      const hz = noteHz(midi);
      const phase = hz * time;
      const wave = 0.65 * Math.sin(TWO_PI * phase) + 0.35 * triangle(phase * 0.5);
      const pan = n % 2 === 0 ? 0.65 : 0.35;
      const voice = wave * padGain * barGain * 0.5;
      left += voice * (1 - pan);
      right += voice * pan;
    }

    // Bass pulse on every beat with a short decay envelope; off-beats lift a
    // fifth above the root so the bed has forward motion.
    const beatPhase = (time % beatSec) / beatSec;
    const beatIndex = Math.floor(time / beatSec);
    const bassHz = noteHz(bassRootAt(time) + (beatIndex % 2 === 1 ? 7 : 0));
    const bassEnv = Math.exp(-beatPhase * 4.5);
    const bass =
      (0.7 * Math.sin(TWO_PI * bassHz * time) + 0.3 * triangle(bassHz * time)) * bassGain * bassEnv;
    left += bass;
    right += bass;

    // Arpeggio plays on 8th notes; each note decays over its slot.
    const step = Math.floor(time / eighthSec);
    const stepPhase = (time % eighthSec) / eighthSec;
    const leadMidi = arpeggio[step % arpeggio.length]!;
    const leadHz = noteHz(leadMidi);
    const leadEnv = Math.exp(-stepPhase * 3.2) * Math.min(1, stepPhase * 40);
    const lead =
      Math.sin(TWO_PI * leadHz * time) * 0.55 * leadGain * leadEnv +
      triangle(leadHz * time) * 0.45 * leadGain * leadEnv;
    const leadPan = (step % 4) / 4;
    left += lead * (1 - leadPan * 0.4);
    right += lead * (0.6 + leadPan * 0.4);

    if (pulse) {
      // Soft kick on each beat, brighter tick on the off-beat for motion.
      const kickEnv = Math.exp(-beatPhase * 14);
      const kickHz = 55 + 90 * Math.exp(-beatPhase * 30);
      const kick = Math.sin(TWO_PI * kickHz * time) * kickEnv * 0.35;
      left += kick;
      right += kick;
      const offPhase = ((time + beatSec / 2) % beatSec) / beatSec;
      const tickEnv = Math.exp(-offPhase * 40);
      const tick = Math.sin(TWO_PI * 6400 * time) * tickEnv * 0.05;
      left += tick * 0.8;
      right += tick * 1.2;
    }

    buffer.left[i] = softLimit(left, 1.1);
    buffer.right[i] = softLimit(right, 1.1);
  }

  applyEdgeFade(buffer, 0.012);
  normalize(buffer, 0.82);
  return buffer;
}

function renderTone(
  durationSec: number,
  voices: Array<{
    startHz: number;
    endHz?: number;
    gain: number;
    attackSec: number;
    decayRate: number;
    wave?: "sine" | "triangle";
    pan?: number;
  }>,
): StereoBuffer {
  const buffer = createBuffer(durationSec);
  const length = buffer.left.length;
  for (let i = 0; i < length; i += 1) {
    const time = i / SAMPLE_RATE;
    let left = 0;
    let right = 0;
    for (const voice of voices) {
      const hz =
        voice.endHz === undefined
          ? voice.startHz
          : voice.startHz + (voice.endHz - voice.startHz) * (time / durationSec);
      const attack = Math.min(1, time / Math.max(0.0005, voice.attackSec));
      const env = attack * Math.exp(-time * voice.decayRate);
      const phase = hz * time;
      const wave = voice.wave === "triangle" ? triangle(phase) : Math.sin(TWO_PI * phase);
      const value = wave * voice.gain * env;
      const pan = voice.pan ?? 0.5;
      left += value * (1 - pan) * 2 * 0.5;
      right += value * pan * 2 * 0.5;
    }
    buffer.left[i] = softLimit(left, 1.1);
    buffer.right[i] = softLimit(right, 1.1);
  }
  // Short tail fade so effects never click at the end.
  const tail = Math.min(length, Math.round(0.01 * SAMPLE_RATE));
  for (let i = 0; i < tail; i += 1) {
    const gain = i / tail;
    const index = length - 1 - i;
    buffer.left[index] = buffer.left[index]! * gain;
    buffer.right[index] = buffer.right[index]! * gain;
  }
  return buffer;
}

function renderClick(): StereoBuffer {
  const buffer = createBuffer(0.05);
  const length = buffer.left.length;
  for (let i = 0; i < length; i += 1) {
    const time = i / SAMPLE_RATE;
    // Sharp onset sample (time 0 is non-zero) followed by a fast decay; the
    // A/V sync fixture detects the first sample above threshold around a cue.
    const impulse = 0.85 * Math.exp(-time / 0.003);
    const body = 0.25 * Math.sin(TWO_PI * 1800 * time) * Math.exp(-time / 0.006);
    const value = softLimit(impulse + body, 0.9);
    buffer.left[i] = value;
    buffer.right[i] = value;
  }
  return buffer;
}

function renderWinner(): StereoBuffer {
  const durationSec = 2;
  const buffer = createBuffer(durationSec);
  const length = buffer.left.length;
  // Four-note ascending fanfare with a held final chord.
  const notes: Array<{ start: number; end: number; midi: number; gain: number }> = [
    { start: 0, end: 0.3, midi: 72, gain: 0.5 },
    { start: 0.25, end: 0.55, midi: 76, gain: 0.5 },
    { start: 0.5, end: 0.8, midi: 79, gain: 0.5 },
    { start: 0.75, end: durationSec, midi: 84, gain: 0.55 },
    { start: 0.75, end: durationSec, midi: 76, gain: 0.3 },
    { start: 0.75, end: durationSec, midi: 79, gain: 0.3 },
  ];
  for (let i = 0; i < length; i += 1) {
    const time = i / SAMPLE_RATE;
    let left = 0;
    let right = 0;
    for (const note of notes) {
      if (time < note.start || time >= note.end) {
        continue;
      }
      const local = time - note.start;
      const attack = Math.min(1, local / 0.02);
      const release = Math.min(1, (note.end - time) / 0.05);
      const env = attack * release * Math.exp(-local * 1.1);
      const hz = noteHz(note.midi);
      const wave = 0.6 * Math.sin(TWO_PI * hz * time) + 0.4 * triangle(hz * time);
      const value = wave * note.gain * env;
      left += value * 0.55;
      right += value * 0.45;
    }
    buffer.left[i] = softLimit(left, 1.1);
    buffer.right[i] = softLimit(right, 1.1);
  }
  applyEdgeFade(buffer, 0.02);
  normalize(buffer, 0.8);
  return buffer;
}

function renderCelebration(): StereoBuffer {
  const durationSec = 2.5;
  const buffer = createBuffer(durationSec);
  const length = buffer.left.length;
  // Sparkling arpeggio over a C major pad.
  const arpeggio = [72, 76, 79, 84, 79, 88, 84, 79, 76, 84, 88, 91];
  const stepSec = 0.16;
  for (let i = 0; i < length; i += 1) {
    const time = i / SAMPLE_RATE;
    let left = 0;
    let right = 0;
    for (const midi of [48, 55, 60, 64, 67]) {
      const hz = noteHz(midi);
      const pad = Math.sin(TWO_PI * hz * time) * 0.12 * Math.exp(-time * 0.6);
      left += pad;
      right += pad;
    }
    const step = Math.floor(time / stepSec);
    if (step < arpeggio.length) {
      const local = time - step * stepSec;
      const env = Math.exp(-local * 6) * Math.min(1, local / 0.005);
      const hz = noteHz(arpeggio[step]!);
      const value = (0.6 * Math.sin(TWO_PI * hz * time) + 0.4 * triangle(hz * time)) * env * 0.45;
      const pan = step % 2 === 0 ? 0.25 : 0.75;
      left += value * (1 - pan) * 1.4;
      right += value * pan * 1.4;
    }
    buffer.left[i] = softLimit(left, 1.1);
    buffer.right[i] = softLimit(right, 1.1);
  }
  applyEdgeFade(buffer, 0.03);
  normalize(buffer, 0.8);
  return buffer;
}

function writeWav(relativeFile: string, buffer: StereoBuffer): number {
  const frames = buffer.left.length;
  const dataBytes = frames * CHANNELS * 2;
  const output = Buffer.alloc(44 + dataBytes);
  output.write("RIFF", 0, "ascii");
  output.writeUInt32LE(36 + dataBytes, 4);
  output.write("WAVE", 8, "ascii");
  output.write("fmt ", 12, "ascii");
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20); // PCM
  output.writeUInt16LE(CHANNELS, 22);
  output.writeUInt32LE(SAMPLE_RATE, 24);
  output.writeUInt32LE(SAMPLE_RATE * CHANNELS * 2, 28);
  output.writeUInt16LE(CHANNELS * 2, 32);
  output.writeUInt16LE(16, 34);
  output.write("data", 36, "ascii");
  output.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    const left = Math.max(-1, Math.min(1, buffer.left[i]!));
    const right = Math.max(-1, Math.min(1, buffer.right[i]!));
    output.writeInt16LE(Math.round(left * 32767), offset);
    output.writeInt16LE(Math.round(right * 32767), offset + 2);
    offset += 4;
  }
  const target = join(OUTPUT_DIR, ...relativeFile.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, output);
  return output.byteLength;
}

const LICENSE = {
  name: "CC0-1.0",
  source: "Procedurally synthesised by scripts/gen-audio.ts (no third-party recordings)",
};

const ASSETS: AssetSpec[] = [
  {
    id: "music-intro-drift",
    name: "Synthetic Drift (intro bed)",
    kind: "music",
    category: "intro",
    durationSec: 4,
    render: (durationSec) =>
      renderMusic({
        durationSec,
        bpm: 84,
        progression: [
          [45, 57, 60, 64],
          [41, 53, 57, 60],
          [48, 60, 64, 67],
          [43, 55, 59, 62],
        ],
        arpeggio: [69, 64, 60, 67, 64, 72, 67, 64],
        padGain: 0.55,
        bassGain: 0.28,
        leadGain: 0.26,
        pulse: false,
      }),
  },
  {
    id: "music-race-drive",
    name: "Synthetic Drive (race bed)",
    kind: "music",
    category: "race",
    durationSec: 8,
    render: (durationSec) =>
      renderMusic({
        durationSec,
        bpm: 120,
        progression: [
          [40, 52, 55, 59],
          [36, 48, 52, 55],
          [43, 55, 59, 62],
          [38, 50, 53, 57],
        ],
        arpeggio: [64, 67, 71, 74, 71, 67, 64, 67, 62, 66, 69, 74, 69, 66, 62, 66],
        padGain: 0.32,
        bassGain: 0.42,
        leadGain: 0.38,
        pulse: true,
      }),
  },
  {
    id: "music-race-arcade",
    name: "Synthetic Arcade (race bed)",
    kind: "music",
    category: "race",
    durationSec: 8,
    render: (durationSec) =>
      renderMusic({
        durationSec,
        bpm: 132,
        progression: [
          [50, 62, 66, 69],
          [45, 57, 61, 64],
          [47, 59, 62, 66],
          [43, 55, 59, 62],
        ],
        arpeggio: [74, 78, 81, 86, 81, 78, 74, 78, 73, 76, 81, 85, 81, 76, 73, 76],
        padGain: 0.28,
        bassGain: 0.44,
        leadGain: 0.4,
        pulse: true,
      }),
  },
  {
    id: "music-outro-calm",
    name: "Synthetic Calm (outro bed)",
    kind: "music",
    category: "outro",
    durationSec: 6,
    render: (durationSec) =>
      renderMusic({
        durationSec,
        bpm: 90,
        progression: [
          [48, 60, 64, 67],
          [45, 57, 60, 64],
          [41, 53, 57, 60],
          [43, 55, 59, 62],
        ],
        arpeggio: [72, 67, 64, 60, 64, 67, 72, 76, 67, 64, 60, 57],
        padGain: 0.5,
        bassGain: 0.3,
        leadGain: 0.28,
        pulse: false,
      }),
  },
  {
    id: "sfx-countdown",
    name: "Countdown beep",
    kind: "sfx",
    category: "countdown",
    durationSec: 0.25,
    render: (durationSec) =>
      renderTone(durationSec, [
        { startHz: 880, gain: 0.7, attackSec: 0.004, decayRate: 7, pan: 0.5 },
        { startHz: 1760, gain: 0.18, attackSec: 0.004, decayRate: 9, pan: 0.5 },
      ]),
  },
  {
    id: "sfx-go",
    name: "Go signal",
    kind: "sfx",
    category: "go",
    durationSec: 0.5,
    render: (durationSec) =>
      renderTone(durationSec, [
        { startHz: 1320, gain: 0.65, attackSec: 0.003, decayRate: 5, pan: 0.5 },
        { startHz: 660, gain: 0.25, attackSec: 0.003, decayRate: 4, pan: 0.5 },
      ]),
  },
  {
    id: "sfx-elimination",
    name: "Elimination sweep",
    kind: "sfx",
    category: "elimination",
    durationSec: 0.6,
    render: (durationSec) =>
      renderTone(durationSec, [
        {
          startHz: 520,
          endHz: 180,
          gain: 0.65,
          attackSec: 0.005,
          decayRate: 2.4,
          wave: "triangle",
          pan: 0.45,
        },
        {
          startHz: 260,
          endHz: 90,
          gain: 0.25,
          attackSec: 0.005,
          decayRate: 2.8,
          pan: 0.55,
        },
      ]),
  },
  {
    id: "sfx-finish",
    name: "Finish chime",
    kind: "sfx",
    category: "finish",
    durationSec: 0.6,
    render: (durationSec) =>
      renderTone(durationSec, [
        { startHz: 988, gain: 0.55, attackSec: 0.004, decayRate: 5, pan: 0.4 },
        { startHz: 1319, gain: 0.45, attackSec: 0.004, decayRate: 5.5, pan: 0.6 },
      ]),
  },
  {
    id: "sfx-winner",
    name: "Winner fanfare",
    kind: "sfx",
    category: "winner",
    durationSec: 2,
    render: () => renderWinner(),
  },
  {
    id: "sfx-celebration",
    name: "Celebration shimmer",
    kind: "sfx",
    category: "celebration",
    durationSec: 2.5,
    render: () => renderCelebration(),
  },
  {
    id: "sfx-click",
    name: "Click cue (sync fixture)",
    kind: "sfx",
    category: "click",
    durationSec: 0.05,
    render: () => renderClick(),
  },
];

const LICENSES = `Audio assets in this directory are generated, not hand-edited.
Do not edit the WAV files; run "pnpm gen:audio" instead.

Sound sources
  Every music bed and sound effect is a deterministic procedural synthesis
  produced by scripts/gen-audio.ts using plain oscillator, envelope and
  filtering math. No third-party recordings, samples or melodies are used.

License
  All generated assets are released under CC0-1.0 (public domain dedication)
  and each manifest entry records this license. The audio manager refuses to
  select or export any asset without a license record (docs/02 §2.6, docs/05 §K).

Output
  48 kHz stereo 16-bit PCM WAV in music/ and sfx/, described by manifest.json.
`;

function main(): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  let totalBytes = 0;
  const assets: Array<Record<string, unknown>> = [];
  for (const spec of ASSETS) {
    const buffer = spec.render(spec.durationSec);
    const file = `${spec.kind}/${spec.id}.wav`;
    const bytes = writeWav(file, buffer);
    totalBytes += bytes;
    const frames = buffer.left.length;
    assets.push({
      id: spec.id,
      name: spec.name,
      kind: spec.kind,
      category: spec.category,
      file,
      durationSec: Number((frames / SAMPLE_RATE).toFixed(6)),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      license: LICENSE,
    });
  }
  const manifest = AudioManifestSchema.parse({ version: 1, assets });
  writeFileSync(
    join(OUTPUT_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(OUTPUT_DIR, "LICENSES.txt"), LICENSES, "utf8");
  process.stdout.write(
    `Wrote ${assets.length} audio assets to ${OUTPUT_DIR} (${(totalBytes / 1024 / 1024).toFixed(2)} MiB)\n`,
  );
}

main();
