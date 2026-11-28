import { describe, expect, test } from "vitest";
import { varint64Bytes, zigzag } from "../../__tests__/helpers/mvt-encode.ts";
import { Reader } from "../protobuf.ts";

const read = (bytes: number[]) => new Reader(Uint8Array.from(bytes));

describe("Reader", () => {
  test("varint64 reads 2^63 - 1 and -5 exactly", () => {
    expect(read(varint64Bytes(2n ** 63n - 1n)).varint64(true)).toBe(2n ** 63n - 1n);
    expect(read(varint64Bytes(-5n)).varint64(true)).toBe(-5);
  });

  test("unsigned varint64 reads values at and above 2^63 as bigint", () => {
    expect(read(varint64Bytes(2n ** 63n)).varint64(false)).toBe(2n ** 63n);
    expect(read(varint64Bytes(2n ** 64n - 1n)).varint64(false)).toBe(2n ** 64n - 1n);
    expect(read(varint64Bytes(-1n)).varint64(true)).toBe(-1);
    expect(read(varint64Bytes(-(2n ** 63n))).varint64(true)).toBe(-(2n ** 63n));
  });

  test("varint64 returns a number up to 2^53 - 1 and a bigint beyond", () => {
    expect(read(varint64Bytes(2n ** 53n - 1n)).varint64(false)).toBe(2 ** 53 - 1);
    expect(read(varint64Bytes(2n ** 53n)).varint64(false)).toBe(2n ** 53n);
    expect(read(varint64Bytes(300n)).varint64(false)).toBe(300);
  });

  test.each([0n, 1n, -1n, 2n, -2n, 2n ** 62n, -(2n ** 63n), 2n ** 63n - 1n])("svarint64 decodes zigzag %s", (n) => {
    const value = read(varint64Bytes(zigzag(n))).svarint64();
    expect(BigInt(value)).toBe(n);
  });

  test("varint reads lengths above 32 bits", () => {
    expect(read(varint64Bytes(2n ** 40n)).varint()).toBe(2 ** 40);
  });

  test("a truncated varint throws", () => {
    expect(() => read([0x80]).varint()).toThrow(RangeError);
    expect(() => read([0x80]).varint64(false)).toThrow(RangeError);
  });

  test("skip passes every wire type", () => {
    // field 1 varint, field 2 64-bit, field 3 len, field 4 32-bit, then field 5 varint 7
    const r = read([0x08, 0x96, 0x01, 0x11, 1, 2, 3, 4, 5, 6, 7, 8, 0x1a, 2, 9, 9, 0x25, 1, 2, 3, 4, 0x28, 7]);
    for (let i = 0; i < 4; i++) {
      r.skip(r.tag().wire);
    }
    expect(r.tag().field).toBe(5);
    expect(r.varint()).toBe(7);
    expect(r.pos).toBe(r.end);
  });

  test("float and double", () => {
    const view = new DataView(new ArrayBuffer(12));
    view.setFloat32(0, 1.5, true);
    view.setFloat64(4, -2.25, true);
    const r = new Reader(new Uint8Array(view.buffer));
    expect(r.float()).toBe(1.5);
    expect(r.double()).toBe(-2.25);
  });

  test("string and bytes", () => {
    const r = read([3, 0xc3, 0xa9, 0x61, 2, 1, 2]);
    expect(r.string()).toBe("éa");
    expect([...r.bytes()]).toEqual([1, 2]);
  });
});
