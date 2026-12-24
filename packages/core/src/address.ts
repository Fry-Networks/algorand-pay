import { createHash, timingSafeEqual } from "node:crypto";

const ALGORAND_ADDRESS_RE = /^[A-Z2-7]{58}$/;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32EncodeNoPad(bytes: Uint8Array): string {
  let out = "";
  let bitBuffer = 0;
  let bitCount = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    bitBuffer = (bitBuffer << 8) | bytes[i]!;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      out += BASE32_ALPHABET[(bitBuffer >>> bitCount) & 0x1f]!;
    }
  }
  if (bitCount > 0) {
    out += BASE32_ALPHABET[(bitBuffer << (5 - bitCount)) & 0x1f]!;
  }
  return out;
}

export function encodeAlgorandAddress(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) {
    throw new Error("Algorand public key must be exactly 32 bytes.");
  }
  const hash = createHash("sha512-256").update(publicKey).digest();
  const checksum = hash.subarray(28, 32);
  const full = new Uint8Array(36);
  full.set(publicKey, 0);
  full.set(checksum, 32);
  return base32EncodeNoPad(full);
}

export function decodeAlgorandAddress(address: string): Uint8Array {
  if (typeof address !== "string" || !ALGORAND_ADDRESS_RE.test(address)) {
    throw new Error(
      "Algorand address must be a 58-character uppercase base32 string.",
    );
  }

  const decoded = Buffer.alloc(36);
  let bitBuffer = 0;
  let bitCount = 0;
  let byteIndex = 0;

  for (let i = 0; i < address.length; i += 1) {
    const val = BASE32_ALPHABET.indexOf(address[i]!);
    if (val < 0) {
      throw new Error("Algorand address contains invalid base32 characters.");
    }
    bitBuffer = (bitBuffer << 5) | val;
    bitCount += 5;
    while (bitCount >= 8) {
      bitCount -= 8;
      decoded[byteIndex++] = (bitBuffer >>> bitCount) & 0xff;
    }
  }

  if (byteIndex !== 36 || bitCount !== 2 || (bitBuffer & 0x03) !== 0) {
    throw new Error("Algorand address has invalid base32 padding bits.");
  }

  const publicKey = decoded.subarray(0, 32);
  const checksum = decoded.subarray(32, 36);

  if (publicKey.every((b) => b === 0)) {
    throw new Error("Algorand address cannot be the all-zero public key.");
  }

  const hash = createHash("sha512-256").update(publicKey).digest();
  const expectedChecksum = hash.subarray(28, 32);
  if (!timingSafeEqual(expectedChecksum, checksum)) {
    throw new Error("Algorand address SHA-512/256 checksum is invalid.");
  }

  return new Uint8Array(publicKey);
}

export function isValidAlgorandAddress(address: unknown): address is string {
  if (typeof address !== "string") return false;
  try {
    decodeAlgorandAddress(address);
    return true;
  } catch {
    return false;
  }
}
