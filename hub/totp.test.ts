import { test } from "node:test";
import assert from "node:assert/strict";
import { base32Encode, base32Decode, totpCode, matchTotp, newTotpSecret, isTotpSecret } from "./totp.js";

test("totp: RFC 6238 부록 B의 SHA1 시험값(8자리)", () => {
  const key = Buffer.from("12345678901234567890", "ascii");
  for (const [t, code] of [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]] as const) {
    assert.equal(totpCode(key, Math.floor(t / 30), 8), code);
  }
});

test("totp: base32 왕복과 새 비밀 형식", () => {
  assert.equal(base32Encode(Buffer.from("12345678901234567890")), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").toString(), "12345678901234567890");
  const s = newTotpSecret();
  assert.ok(isTotpSecret(s));
  assert.equal(base32Encode(base32Decode(s)), s);
});

test("totp: 앞뒤 1칸만 맞고 2칸 어긋나면 거절, 6자리가 아니면 거절", () => {
  const key = Buffer.from("12345678901234567890");
  const now = 90_000_000_000;
  const step = now / 30_000;
  for (const d of [-1, 0, 1]) assert.equal(matchTotp(key, totpCode(key, step + d), now), step + d);
  for (const d of [-2, 2]) assert.equal(matchTotp(key, totpCode(key, step + d), now), null);
  assert.equal(matchTotp(key, "12345", now), null);
  assert.equal(matchTotp(key, "abcdef", now), null);
});
