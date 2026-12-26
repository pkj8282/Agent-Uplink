// 관리 잠금의 앱 쪽: 실제 시험 Hub + 가짜 UAC(스크립트를 읽어 메모리 저장소에 적용). 실제 HKLM·UAC는 쓰지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { startTestHub, tempDir, MemoryLockStore } from "../../hub/testing.js";
import { base32Decode, totpCode } from "../../hub/totp.js";
import { AdminClient, HubOpError, toResult } from "./adminClient.js";
import { createLockController, gated, lockNowFor, openViewer, watchPowerLock } from "./lockController.js";
import { otpauthUri, qrRows } from "./lockQr.js";
import { elevatedScript, parseUacPolicy, type ElevateResult, type UacPolicy } from "./lockElevate.js";

const SID = "S-1-5-21-1-2-3-1001";
const OK_UAC: UacPolicy = { uacOff: false, noPrompt: false, noSecureDesktop: false, autoLogon: false };

async function setup(uac: UacPolicy = OK_UAC, hello: () => Promise<"verified"> = async () => "verified") {
  const store = new MemoryLockStore();
  let answer: ElevateResult = "ok";
  const t = await startTestHub({ lockStore: store, helloVerifier: hello });
  const client = new AdminClient({ port: t.port, keyPath: path.join(t.dataDir, "admin.key") });
  const dir = tempDir("uplink-lock-app-");
  const lock = createLockController({
    client,
    dir,
    encrypt: async (s) => Buffer.from(`enc:${s}`),
    decrypt: async (b) => b.toString().slice(4),
    elevate: async (script) => {
      if (answer !== "ok") return answer;
      const method = script.match(/SetValue\('method', '(hello|otp)'\)/)?.[1] as "hello" | "otp" | undefined;
      store.state = method ? { method, secretHash: script.match(/SetValue\('secretHash', '([0-9a-f]{64})'\)/)?.[1], events: [] } : { method: null, events: [] };
      return "ok";
    },
    sid: async () => SID,
    uac: async () => uac,
    msg: (k) => k,
  });
  const done = () => { client.dropSession(); t.hub.stop(); };
  return { ...t, store, client, lock, dir, done, setAnswer: (a: ElevateResult) => { answer = a; } };
}

const code = (secret: string, offset = 0) => totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000) + offset);
const codeOf = (e: unknown) => (e instanceof HubOpError ? e.code : String(e));
const rejects = (p: Promise<unknown>, expected: string) => assert.rejects(p, (e: unknown) => codeOf(e) === expected);

test("켜기(OTP) → 바로 해제 → 다른 클라이언트는 admin.key만으로 거부 → 다시 인증 → 끄기", async () => {
  const s = await setup();
  const { secret, qr } = await s.lock.enrollStart();
  assert.deepEqual(qr, qrRows(otpauthUri(secret)), "QR은 이번에 받은 비밀의 URI");
  await s.lock.enable({ method: "otp", secret, code: code(secret) }, "0");
  assert.equal(s.store.state.method, "otp");
  assert.equal(fs.readFileSync(path.join(s.dir, "lock-otp.bin"), "utf8"), `enc:${secret}`);
  assert.ok((await s.client.snapshot()).config);

  const other = new AdminClient({ port: s.port, keyPath: path.join(s.dataDir, "admin.key") });
  await rejects(other.snapshot(), "locked");
  await rejects(other.emptyTrash(), "locked");

  await rejects(s.client.emptyTrash(), "reauth_required");
  await rejects(s.lock.disable(), "reauth_required");
  assert.equal(s.store.state.method, "otp", "다시 인증 전에는 끄지 않는다");
  await s.lock.reauth(code(secret, 1), "0");
  await s.lock.disable();
  assert.equal(s.store.state.method, null);
  assert.equal(fs.existsSync(path.join(s.dir, "lock-otp.bin")), false);
  assert.equal((await s.lock.view()).recovered, false);
  s.done();
});

test("UAC에서 '아니요'면 바뀌지 않고 비밀 파일을 남기지 않는다. 틀린 코드·UAC 꺼짐이면 켜지 않는다", async () => {
  const s = await setup();
  const { secret } = await s.lock.enrollStart();
  const wrong = String((Number(code(secret)) + 500_000) % 1_000_000).padStart(6, "0");
  await rejects(s.lock.enable({ method: "otp", secret, code: wrong }, "0"), "lock_code_wrong");
  s.setAnswer("canceled");
  await rejects(s.lock.enable({ method: "otp", secret, code: code(secret) }, "0"), "elevate_canceled");
  assert.equal(s.store.state.method, null);
  assert.deepEqual(fs.readdirSync(s.dir), []);
  s.done();
  const off = await setup({ ...OK_UAC, uacOff: true });
  await rejects(off.lock.enable({ method: "hello" }, "0"), "uac_off");
  assert.equal(off.store.state.method, null);
  off.done();
});

test("비밀 파일을 지워도 잠금은 풀리지 않고 복구만 된다. 복구·바깥에서 꺼짐 알림", async () => {
  const s = await setup();
  const { secret } = await s.lock.enrollStart();
  await s.lock.enable({ method: "otp", secret, code: code(secret) }, "0");
  s.client.dropSession();
  fs.rmSync(path.join(s.dir, "lock-otp.bin"));
  await rejects(s.lock.unlock(code(secret, 1), "0"), "lock_secret_mismatch");
  assert.equal((await s.lock.view()).method, "otp");
  await s.lock.recover();
  assert.equal(s.store.state.method, null);
  assert.ok((await s.client.snapshot()).config);

  // 이 앱 밖(다른 판·관리자)에서 꺼지면 한 번 알린다
  await s.lock.enable({ method: "hello" }, "0");
  s.store.state = { method: null, events: [] };
  assert.equal((await s.lock.view()).recovered, true);
  assert.equal((await s.lock.view()).recovered, false);
  s.done();
});

test("Windows 방법: 켜면 잠금 화면에서 해제, 세션은 앱이 끊으면 사라진다", async () => {
  const s = await setup();
  await s.lock.enable({ method: "hello" }, "123");
  assert.equal((await s.lock.view()).unlocked, false);
  await s.lock.unlock(undefined, "123");
  assert.equal((await s.lock.view()).unlocked, true);
  await s.client.touch();
  s.client.dropSession();
  await rejects(s.client.snapshot(), "locked");
  s.done();
});

test("상승 스크립트: 형식이 틀린 값은 만들지 않고, 끄기는 지우기만 한다. 시험 상의 값 해석", () => {
  assert.throws(() => elevatedScript("S-1-5'; calc", { kind: "clear" }));
  assert.throws(() => elevatedScript(SID, { kind: "set", method: "otp", secretHash: "x'" }));
  const clear = elevatedScript(SID, { kind: "clear" });
  assert.match(clear, /DeleteSubKeyTree/);
  assert.doesNotMatch(clear, /CreateSubKey|SetValue/);
  assert.match(elevatedScript(SID, { kind: "set", method: "hello" }), /S-1-3-4/);

  const policy = "    EnableLUA    REG_DWORD    0x1\r\n    ConsentPromptBehaviorAdmin    REG_DWORD    0x5\r\n    PromptOnSecureDesktop    REG_DWORD    0x1\r\n";
  assert.deepEqual(parseUacPolicy(policy, "    AutoAdminLogon    REG_SZ    0\r\n"), OK_UAC);
  assert.deepEqual(parseUacPolicy(policy.replace(/0x[15]/g, "0x0"), "    AutoAdminLogon    REG_SZ    1\r\n"), { uacOff: true, noPrompt: true, noSecureDesktop: true, autoLogon: true });
});

test("UAC가 꺼져 있으면 OTP 등록도 비밀(QR)을 만들기 전에 거절한다", async () => {
  const s = await setup({ ...OK_UAC, uacOff: true });
  let asked = 0;
  const enroll = s.client.lockEnroll.bind(s.client);
  s.client.lockEnroll = async () => { asked++; return enroll(); };
  await rejects(s.lock.enrollStart(), "uac_off");
  assert.equal(asked, 0);
  s.done();
});

test("다시 인증 중에 잠기면 '잠겨서 안 했다'로 답하고, 그냥 취소면 Hub의 답을 그대로 둔다", async () => {
  const s = await setup();
  const { secret } = await s.lock.enrollStart();
  await s.lock.enable({ method: "otp", secret, code: code(secret) }, "0");
  const events: string[] = [];
  let during = () => {};
  let asked = 0;
  const gate = () => gated(() => toResult(() => s.client.emptyTrash()), {
    askReauth: async () => { asked++; during(); return false; },
    lockStatus: () => s.client.lockStatus(),
    onLocked: () => events.push("locked"),
    lockedMessage: () => "잠겨서 안 함",
  });
  const cancelled = await gate();
  assert.equal(!cancelled.ok && cancelled.code, "reauth_required");
  assert.deepEqual(events, []);

  during = () => s.client.dropSession(); // 유휴·화면 잠금
  const locked = await gate();
  assert.deepEqual(!locked.ok && [locked.code, locked.error], ["locked", "잠겨서 안 함"]);
  assert.deepEqual(events, ["locked"]);
  assert.equal(asked, 2);
  s.done();
});

test("해제를 기다리는 사이에 잠그면 해제가 끝나도 풀지 않는다(Windows 확인 중·상태를 묻는 중)", async () => {
  let during = () => {};
  const s = await setup(OK_UAC, async () => { during(); return "verified"; });
  await s.lock.enable({ method: "hello" }, "0");
  let notified = 0;
  const lockNow = lockNowFor(s.client, () => { notified++; });

  during = lockNow; // Windows 확인 창이 떠 있을 때
  await rejects(s.lock.unlock(undefined, "0"), "locked");
  assert.equal(s.client.hasSession, false);
  assert.equal(notified, 1, "세션이 없어도 화면에 알린다");
  await rejects(s.client.snapshot(), "locked");

  during = () => {};
  const status = s.client.lockStatus.bind(s.client);
  s.client.lockStatus = async () => { const v = await status(); lockNow(); return v; }; // 증명을 만들기 전
  await rejects(s.lock.unlock(undefined, "0"), "locked");
  assert.equal(s.client.hasSession, false);

  s.client.lockStatus = status;
  await s.lock.unlock(undefined, "0"); // 그 뒤의 해제는 된다
  assert.equal(s.client.hasSession, true);
  s.done();
});

test("OTP를 켜는 사이에 잠그면 켜기만 하고 자동으로 풀지 않는다", async () => {
  for (const at of ["lockEnrollCheck", "lockStatus"] as const) {
    const s = await setup();
    const { secret } = await s.lock.enrollStart();
    const real = (s.client[at] as (...a: unknown[]) => Promise<unknown>).bind(s.client);
    (s.client as any)[at] = async (...a: unknown[]) => { const v = await real(...a); s.client.dropSession(); return v; };
    await s.lock.enable({ method: "otp", secret, code: code(secret) }, "0");
    assert.equal(s.store.state.method, "otp", at);
    assert.equal(s.client.hasSession, false, at);
    s.done();
  }
});

test("화면 잠금·절전이면 잠그고, 깨어남(resume, 두 번 와도)은 아무것도 바꾸지 않는다", async () => {
  const s = await setup();
  await s.lock.enable({ method: "hello" }, "0");
  const power = new EventEmitter();
  let notified = 0;
  watchPowerLock(power, lockNowFor(s.client, () => { notified++; }));
  for (const event of ["lock-screen", "suspend"]) {
    await s.lock.unlock(undefined, "0");
    notified = 0;
    power.emit(event);
    assert.equal(s.client.hasSession, false, event);
    assert.equal(notified, 1, event);
    await rejects(s.client.snapshot(), "locked");
    power.emit("resume");
    power.emit("resume");
    assert.equal(s.client.hasSession, false, event);
    await s.lock.unlock(undefined, "0"); // 깨어난 뒤 해제
    power.emit("resume"); // 늦게 온 두 번째 resume
    assert.equal(s.client.hasSession, true, event);
    assert.equal(notified, 1, event);
  }
  s.done();
});

test("브라우저 뷰어: 잠겨 있거나 표를 받는 사이에 잠그면 열지 않는다", async () => {
  const s = await setup();
  await s.lock.enable({ method: "hello" }, "0");
  const opened: string[] = [];
  const run = () => openViewer(s.client, undefined, { open: async (url) => { opened.push(url); }, msg: (k) => k });
  await rejects(run(), "locked");
  await s.lock.unlock(undefined, "0");
  // 시험 Hub는 뷰어를 켜지 않는다 — 표(주소)만 흉내 낸다
  const real = async () => `http://127.0.0.1:1234/#t=${"a".repeat(64)}`;
  s.client.viewerTicket = real;
  s.client.viewerTicket = async () => { const url = await real(); s.client.dropSession(); return url; };
  await rejects(run(), "locked");
  assert.deepEqual(opened, []);
  s.client.viewerTicket = real;
  await s.lock.unlock(undefined, "0");
  await run();
  assert.equal(opened.length, 1);
  s.done();
});
