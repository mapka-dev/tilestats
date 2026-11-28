import murmurhash from "murmurhash";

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
    const written = encoder.encodeInto(key, buffer).written;
    const bytes = buffer.subarray(0, written);
    const h1 = murmurhash.v3(bytes, 0);
    const h2 = murmurhash.v3(bytes, 0x9747b28c);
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
