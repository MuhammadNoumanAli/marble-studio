const UINT32_MASK = 0xffffffffn;
const UINT64_MASK = 0xffffffffffffffffn;

export type SeedInput = bigint | string | number;

/** Parses a 64-bit seed from a bigint, 16-character hex string or decimal string. */
export function parseSeed(input: SeedInput): bigint {
  let value: bigint;
  if (typeof input === "bigint") {
    value = input;
  } else if (typeof input === "number") {
    if (!Number.isSafeInteger(input) || input < 0) {
      throw new RangeError("Numeric seeds must be non-negative safe integers");
    }
    value = BigInt(input);
  } else {
    const trimmed = input.trim().toLowerCase();
    if (/^[0-9a-f]{16}$/.test(trimmed)) {
      value = BigInt(`0x${trimmed}`);
    } else if (/^[0-9]+$/.test(trimmed)) {
      value = BigInt(trimmed);
    } else {
      throw new Error("Seed must be 16 hex characters or a decimal integer");
    }
  }

  if (value < 0n || value > UINT64_MASK) {
    throw new RangeError("Seed must fit in an unsigned 64-bit integer");
  }
  return value;
}

export function seedToHex(seed: bigint): string {
  if (seed < 0n || seed > UINT64_MASK) {
    throw new RangeError("Seed must fit in an unsigned 64-bit integer");
  }
  return seed.toString(16).padStart(16, "0");
}

/**
 * Deterministic sfc32 generator. The whole 64-bit seed is mixed into 32-bit
 * state words; the same seed always produces the same sequence.
 */
export class SeededRandom {
  readonly seed: bigint;
  private a = 0;
  private b = 0;
  private c = 0;
  private d = 0;

  constructor(seed: SeedInput) {
    this.seed = parseSeed(seed);
    const low = Number(this.seed & UINT32_MASK);
    const high = Number((this.seed >> 32n) & UINT32_MASK);
    const mixed = this.seed ^ 0x9e3779b97f4a7c15n;
    this.a = low;
    this.b = high;
    this.c = Number(mixed & UINT32_MASK);
    this.d = Number((mixed >> 32n) & UINT32_MASK) ^ 0x1b873593;
    if ((this.a | this.b | this.c | this.d) === 0) {
      this.a = 0x9e3779b9;
    }
    for (let index = 0; index < 12; index += 1) {
      this.nextUint32();
    }
  }

  nextUint32(): number {
    let t = (this.a + this.b) >>> 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.d = (this.d + 1) >>> 0;
    t = (t + this.d) >>> 0;
    this.c = (this.c + t) >>> 0;
    return t >>> 0;
  }

  /** Uniform float in [0, 1). */
  nextFloat(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Uniform float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + (max - min) * this.nextFloat();
  }
}
