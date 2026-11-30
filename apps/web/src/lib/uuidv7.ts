import { randomBytes } from "node:crypto";

const MAX_TIMESTAMP = 2 ** 48 - 1;

/**
 * Returns an RFC 9562 UUIDv7 string. The first 48 bits are the Unix time in milliseconds
 * (big-endian). The other bits are random, except the version and variant bits.
 */
export function uuidv7(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIMESTAMP) {
    throw new RangeError("uuidv7: timestamp must be an integer from 0 to 2^48 - 1");
  }
  const bytes = randomBytes(16);
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
