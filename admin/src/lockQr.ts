// OTP 등록 QR. 비밀이 들어가므로 이 PC 안(main 프로세스)에서만 만들고 파일·기록·바깥으로 보내지 않는다.
import qrcode from "qrcode-generator";

/** Google Authenticator가 읽는 등록 주소. 값(SHA-1·6자리·30초)은 hub/totp.ts와 같다. */
export const otpauthUri = (secret: string): string =>
  `otpauth://totp/Agent-Uplink:admin?secret=${secret}&issuer=Agent-Uplink&algorithm=SHA1&digits=6&period=30`;

/** QR의 칸들: 줄마다 "1"(검정)·"0". 여백은 그리는 쪽이 넣는다. */
export function qrRows(text: string): string[] {
  const qr = qrcode(0, "M"); // 0 = 크기 자동
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (qr.isDark(y, x) ? "1" : "0")).join(""));
}
