/**
 * Canonical Algorand MessagePack encoder:
 * - Object keys sorted lexicographically (UTF-8 code unit order).
 * - Omitted zero/empty/undefined fields per Algorand consensus canonical encoding.
 * - Minimal integer, string, bin, array, and map headers.
 */

export type MsgPackValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | MsgPackValue[]
  | { [key: string]: MsgPackValue | undefined };

function encodeUint(value: bigint, out: number[]): void {
  if (value < 0n) {
    throw new Error("Algorand canonical msgpack does not support negative integers.");
  }
  if (value <= 0x7fn) {
    out.push(Number(value));
  } else if (value <= 0xffn) {
    out.push(0xcc, Number(value));
  } else if (value <= 0xffffn) {
    const n = Number(value);
    out.push(0xcd, (n >>> 8) & 0xff, n & 0xff);
  } else if (value <= 0xffffffffn) {
    const n = Number(value);
    out.push(
      0xce,
      (n >>> 24) & 0xff,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    );
  } else if (value <= 0xffffffffffffffffn) {
    out.push(0xcf);
    for (let shift = 56n; shift >= 0n; shift -= 8n) {
      out.push(Number((value >> shift) & 0xffn));
    }
  } else {
    throw new Error("Integer exceeds uint64 range.");
  }
}

function encodeString(value: string, out: number[]): void {
  const bytes = Buffer.from(value, "utf8");
  const len = bytes.length;
  if (len <= 31) {
    out.push(0xa0 | len);
  } else if (len <= 0xff) {
    out.push(0xd9, len);
  } else if (len <= 0xffff) {
    out.push(0xda, (len >>> 8) & 0xff, len & 0xff);
  } else {
    out.push(
      0xdb,
      (len >>> 24) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 8) & 0xff,
      len & 0xff,
    );
  }
  for (let i = 0; i < len; i += 1) {
    out.push(bytes[i]!);
  }
}

function encodeBin(bytes: Uint8Array, out: number[]): void {
  const len = bytes.length;
  if (len <= 0xff) {
    out.push(0xc4, len);
  } else if (len <= 0xffff) {
    out.push(0xc5, (len >>> 8) & 0xff, len & 0xff);
  } else {
    out.push(
      0xc6,
      (len >>> 24) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 8) & 0xff,
      len & 0xff,
    );
  }
  for (let i = 0; i < len; i += 1) {
    out.push(bytes[i]!);
  }
}

function isEmptyCanonicalValue(v: MsgPackValue | undefined): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "boolean") return v === false;
  if (typeof v === "number") return v === 0;
  if (typeof v === "bigint") return v === 0n;
  if (typeof v === "string") return v.length === 0;
  if (v instanceof Uint8Array) return v.length === 0;
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function encodeValue(value: MsgPackValue, out: number[]): void {
  if (value === null) {
    out.push(0xc0);
    return;
  }
  if (typeof value === "boolean") {
    out.push(value ? 0xc3 : 0xc2);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error("Only non-negative integers are permitted in canonical msgpack.");
    }
    encodeUint(BigInt(value), out);
    return;
  }
  if (typeof value === "bigint") {
    encodeUint(value, out);
    return;
  }
  if (typeof value === "string") {
    encodeString(value, out);
    return;
  }
  if (value instanceof Uint8Array) {
    encodeBin(value, out);
    return;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    if (len <= 15) {
      out.push(0x90 | len);
    } else if (len <= 0xffff) {
      out.push(0xdc, (len >>> 8) & 0xff, len & 0xff);
    } else {
      out.push(
        0xdd,
        (len >>> 24) & 0xff,
        (len >>> 16) & 0xff,
        (len >>> 8) & 0xff,
        len & 0xff,
      );
    }
    for (const item of value) {
      encodeValue(item, out);
    }
    return;
  }

  const entries = Object.entries(value)
    .filter(([, v]) => !isEmptyCanonicalValue(v))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const len = entries.length;
  if (len <= 15) {
    out.push(0x80 | len);
  } else if (len <= 0xffff) {
    out.push(0xde, (len >>> 8) & 0xff, len & 0xff);
  } else {
    out.push(
      0xdf,
      (len >>> 24) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 8) & 0xff,
      len & 0xff,
    );
  }
  for (const [k, v] of entries) {
    encodeString(k, out);
    encodeValue(v as MsgPackValue, out);
  }
}

export function encodeCanonicalMsgpack(value: MsgPackValue): Uint8Array {
  const out: number[] = [];
  encodeValue(value, out);
  return new Uint8Array(out);
}
