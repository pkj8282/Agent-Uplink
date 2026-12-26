// OTP 등록 QR: 만든 그림을 다른 라이브러리(jsQR)로 읽어 otpauth URI와 같은지 본다. 여기의 비밀은 시험 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import jsQRModule from "jsqr";
import { otpauthUri, qrRows } from "./lockQr.js";

const jsQR = jsQRModule as unknown as typeof jsQRModule.default;

/** 화면과 같이 여백 4칸을 두고 한 칸을 4px로 그려 읽는다. */
function decode(rows: string[]): string | undefined {
  const scale = 4, quiet = 4;
  const size = (rows.length + quiet * 2) * scale;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (rows[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet] === "1") px.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
    }
  }
  return jsQR(px, size, size)?.data;
}

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

test("otpauth URI: 손 입력과 같은 값(SHA-1·6자리·30초)", () => {
  assert.equal(otpauthUri(SECRET), `otpauth://totp/Agent-Uplink:admin?secret=${SECRET}&issuer=Agent-Uplink&algorithm=SHA1&digits=6&period=30`);
});

test("QR을 읽으면 otpauth URI가 그대로 나온다", () => {
  const rows = qrRows(otpauthUri(SECRET));
  assert.ok(rows.every((r) => r.length === rows.length && /^[01]+$/.test(r)), "정사각형 0/1");
  assert.equal(decode(rows), otpauthUri(SECRET));
});
