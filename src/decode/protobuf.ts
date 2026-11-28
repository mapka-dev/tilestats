const decoder = new TextDecoder();
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
const minSafe = BigInt(Number.MIN_SAFE_INTEGER);

function truncated(): RangeError {
  return new RangeError("Truncated protobuf message");
}

export class Reader {
  readonly end: number;
  pos = 0;
  private readonly data: Uint8Array;
  private readonly view: DataView;
  // Reused by tag(): the hot loop reads it immediately and never keeps it.
  private readonly current = { field: 0, wire: 0 };

  constructor(bytes: Uint8Array) {
    this.data = bytes;
    this.end = bytes.length;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  tag(): { field: number; wire: number } {
    const key = this.varint();
    this.current.field = Math.floor(key / 8);
    this.current.wire = key % 8;
    return this.current;
  }

  /** Exact up to 2^53; for lengths, keys and tags. */
  varint(): number {
    const { data: bytes, end } = this;
    let pos = this.pos;
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      if (pos >= end) {
        throw truncated();
      }
      const byte = bytes[pos++];
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        this.pos = pos;
        return result;
      }
      scale *= 128;
    }
    throw new RangeError("Malformed varint");
  }

  varint64(signed: boolean): number | bigint {
    const { data: bytes, end } = this;
    let pos = this.pos;
    let lo = 0;
    let hi = 0;
    let i = 0;
    for (;; i++) {
      if (i === 10) {
        throw new RangeError("Malformed varint");
      }
      if (pos >= end) {
        throw truncated();
      }
      const byte = bytes[pos++];
      const bits = byte & 0x7f;
      if (i < 4) {
        lo |= bits << (7 * i);
      } else if (i === 4) {
        lo |= bits << 28;
        hi = bits >>> 4;
      } else {
        // bits 35..63 land in hi; the tenth byte only contributes bit 63
        hi |= bits << (7 * (i - 5) + 3);
      }
      if (byte < 0x80) {
        break;
      }
    }
    this.pos = pos;
    lo >>>= 0;
    hi >>>= 0;
    if (hi === 0) {
      return lo;
    }
    if (signed && hi >= 0x80000000) {
      // negative: two's complement
      const negative = -(((~hi >>> 0) * 4294967296 + (~lo >>> 0)) + 1);
      if (negative >= Number.MIN_SAFE_INTEGER) {
        return negative;
      }
      return BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt(lo));
    }
    if (hi < 0x200000) {
      return hi * 4294967296 + lo;
    }
    const value = (BigInt(hi) << 32n) | BigInt(lo);
    if (signed) {
      const exact = BigInt.asIntN(64, value);
      return exact >= minSafe && exact <= maxSafe ? Number(exact) : exact;
    }
    return value <= maxSafe ? Number(value) : value;
  }

  svarint64(): number | bigint {
    const raw = this.varint64(false);
    if (typeof raw === "number") {
      // zigzag on a safe integer: halve, sign from the low bit
      const half = Math.floor(raw / 2);
      return raw % 2 === 0 ? half : -half - 1;
    }
    const value = (raw >> 1n) ^ -(raw & 1n);
    return value >= minSafe && value <= maxSafe ? Number(value) : value;
  }

  float(): number {
    this.need(4);
    const value = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return value;
  }

  double(): number {
    this.need(8);
    const value = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return value;
  }

  string(): string {
    return decoder.decode(this.bytes());
  }

  bytes(): Uint8Array {
    const length = this.varint();
    this.need(length);
    const out = this.data.subarray(this.pos, this.pos + length);
    this.pos += length;
    return out;
  }

  skip(wire: number): void {
    switch (wire) {
      case 0:
        this.varint64(false);
        return;
      case 1:
        this.need(8);
        this.pos += 8;
        return;
      case 2: {
        const length = this.varint();
        this.need(length);
        this.pos += length;
        return;
      }
      case 5:
        this.need(4);
        this.pos += 4;
        return;
      default:
        throw new RangeError(`Unsupported protobuf wire type ${wire}`);
    }
  }

  private need(length: number): void {
    if (this.pos + length > this.end) {
      throw truncated();
    }
  }
}
