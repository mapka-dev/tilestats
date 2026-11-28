const c1 = 0xcc9e2d51;
const c2 = 0x1b873593;

export function murmur3(bytes: Uint8Array, length: number, seed: number): number {
  let h = seed | 0;
  const blocks = length & ~3;
  for (let i = 0; i < blocks; i += 4) {
    let k = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  const tail = length & 3;
  if (tail > 0) {
    if (tail === 3) {
      k ^= bytes[blocks + 2] << 16;
    }
    if (tail >= 2) {
      k ^= bytes[blocks + 1] << 8;
    }
    k ^= bytes[blocks];
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
  }
  h ^= length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const precision = 12;
const registerCount = 1 << precision;
const alpha = 0.7213 / (1 + 1.079 / registerCount);
const encoder = new TextEncoder();
let buffer = new Uint8Array(1024);

export class HyperLogLog {
  static readonly precision = precision;
  private readonly registers = new Uint8Array(registerCount);

  add(key: string): void {
    // UTF-8 needs at most three bytes per UTF-16 code unit.
    if (buffer.length < key.length * 3) {
      buffer = new Uint8Array(key.length * 3);
    }
    const length = encoder.encodeInto(key, buffer).written;
    const h1 = murmur3(buffer, length, 0);
    const h2 = murmur3(buffer, length, 0x9747b28c);
    const index = h1 >>> 20;
    const high = h1 & 0xfffff;
    // Leading zeros of the 52-bit word (high << 32 | h2).
    let zeros = 52;
    if (high !== 0) {
      zeros = Math.clz32(high) - 12;
    } else if (h2 !== 0) {
      zeros = 20 + Math.clz32(h2);
    }
    const rank = zeros + 1;
    if (rank > this.registers[index]) {
      this.registers[index] = rank;
    }
  }

  merge(other: HyperLogLog): void {
    for (let i = 0; i < registerCount; i++) {
      if (other.registers[i] > this.registers[i]) {
        this.registers[i] = other.registers[i];
      }
    }
  }

  estimate(): number {
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < registerCount; i++) {
      const r = this.registers[i];
      sum += 2 ** -r;
      if (r === 0) {
        zeros++;
      }
    }
    const raw = (alpha * registerCount * registerCount) / sum;
    if (raw <= 2.5 * registerCount && zeros > 0) {
      return registerCount * Math.log(registerCount / zeros);
    }
    return raw;
  }

  toBase64(): string {
    return Buffer.from(this.registers).toString("base64");
  }

  static fromBase64(text: string): HyperLogLog {
    const bytes = Buffer.from(text, "base64");
    if (bytes.length !== registerCount) {
      throw new RangeError(`Expected ${registerCount} registers, got ${bytes.length}`);
    }
    const hll = new HyperLogLog();
    hll.registers.set(bytes);
    return hll;
  }
}
