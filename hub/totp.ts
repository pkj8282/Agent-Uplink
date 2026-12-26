// TOTP(RFC 6238): HMAC-SHA1, 6자리, 30초, 앞뒤 1칸 허용. Google Authenticator와 맞추는 값이라 바꾸지 않는다.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const STEP_SECONDS = 30;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(value >> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of text) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("base32");
    value = ((value << 5) | i) & 0xfff;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >> bits) & 0xff); }
  }
  return Buffer.from(out);
}

/** 새 비밀(160비트)을 base32로. */
export const newTotpSecret = (): string => base32Encode(randomBytes(20));
export const isTotpSecret = (x: unknown): x is string => typeof x === "string" && /^[A-Z2-7]{32}$/.test(x);

export function totpCode(key: Buffer, step: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(msg).digest();
  const off = mac[mac.length - 1] & 15;
  const num = (mac.readUInt32BE(off) & 0x7fffffff) % 10 ** digits;
  return String(num).padStart(digits, "0");
}

/** 맞는 칸 번호(now ± 1칸), 없으면 null. */
export function matchTotp(key: Buffer, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = Math.floor(nowMs / 1000 / STEP_SECONDS);
  let found: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    if (timingSafeEqual(Buffer.from(totpCode(key, step)), Buffer.from(code))) found = step;
  }
  return found;
}
