// 관리 잠금: 잠금이 켜지면 admin.key만으로는 어떤 관리 명령도 통과하지 못한다. 실패 대기·코드 재사용·세션 수명.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient, MemoryLockStore } from "./testing.js";
import { LockManager, secretHashOf, gateFor, IDLE_MS, FRESH_MS } from "./lock.js";
import { parseLockQuery, RegistryLockStore } from "./lockStore.js";
import { helloResultOf, type HelloResult } from "./hello.js";
import { base32Decode, newTotpSecret, totpCode } from "./totp.js";

const code = (secret: string, at = Date.now()) => totpCode(base32Decode(secret), Math.floor(at / 30_000));
const wrong = (secret: string, at: number) => {
  const valid = new Set([-1, 0, 1].map((d) => code(secret, at + d * 30_000)));
  let n = 0;
  while (valid.has(String(n).padStart(6, "0"))) n++;
  return String(n).padStart(6, "0");
};

function otpStore(secret: string): MemoryLockStore {
  const s = new MemoryLockStore();
  s.state = { method: "otp", secretHash: secretHashOf(secret), events: [] };
  return s;
}

async function setup(lockStore: MemoryLockStore, helloVerifier?: () => Promise<HelloResult>) {
  const t = await startTestHub({ lockStore, ...(helloVerifier ? { helloVerifier } : {}) });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const admin = new TestClient(t.port); await admin.ready();
  const req = (op: string, p: object = {}) => admin.req(op, { token, ...p });
  const done = () => { admin.close(); t.hub.stop(); };
  return { ...t, token, admin, req, done };
}

/** protocol.ts에 적힌 관리 명령 전부 + connAdmin의 case 전부 — 새 명령이 문을 우회하면 여기서 걸린다. */
function allAdminOps(): string[] {
  const src = ["shared/protocol.ts", "hub/server.ts"].map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n");
  const ops = [...src.matchAll(/(?:op: |case )"(admin_[a-z0-9_]+)"/g)].map((m) => m[1]);
  return [...new Set(ops)];
}

test("잠금 꺼짐(기본): admin.key만으로 관리 명령이 된다", async () => {
  const s = await setup(new MemoryLockStore());
  assert.equal((await s.req("admin_snapshot")).ok, true);
  assert.equal((await s.req("admin_empty_trash")).ok, true);
  assert.deepEqual((await s.req("admin_lock_status") as any).lock, { method: null, broken: false, unlocked: false });
  assert.equal((await s.req("admin_unlock")).code, "lock_off");
  s.done();
});

test("잠금 켜짐: admin.key만으로는 모든 관리 명령이 거부된다(상태 조회·해제·언어만 예외)", async () => {
  const s = await setup(otpStore(newTotpSecret()));
  const ops = allAdminOps();
  assert.ok(ops.length > 50, `명령 수 ${ops.length}`);
  for (const op of ops) {
    if (op === "admin_lock_status" || op === "admin_unlock") continue;
    for (const session of [undefined, "a".repeat(64)]) {
      const r = await s.req(op, { session, patch: { allowDevDelete: true } });
      assert.equal(r.ok, false, op);
      assert.equal(r.code, "locked", op);
    }
  }
  // 언어만 바꾸는 것은 된다. 언어에 다른 키를 섞으면 안 된다.
  assert.equal((await s.req("admin_set_config", { patch: { language: "en" } })).ok, true);
  assert.equal((await s.req("admin_set_config", { patch: { language: "en", allowDevDelete: true } })).code, "locked");
  // 해제 시도 자체도 admin.key는 필요하다.
  assert.equal((await s.admin.req("admin_unlock", { token: "x".repeat(64) })).code, "admin_auth_failed");
  s.done();
});

test("OTP 해제 → 세션으로 통과, 민감한 작업은 다시 인증, 같은 코드는 재사용 못 함, 잠그면 끝", async () => {
  const secret = newTotpSecret();
  const store = otpStore(secret);
  const s = await setup(store);
  assert.equal((await s.req("admin_unlock", { secret: newTotpSecret(), code: code(secret) })).code, "lock_secret_mismatch");
  assert.equal(store.state.events.length, 0, "비밀이 틀린 시도는 세지 않는다");
  const c = code(secret);
  const u = await s.req("admin_unlock", { secret, code: c }) as any;
  assert.equal(u.ok, true);
  const session = u.session as string;
  assert.equal((await s.req("admin_snapshot", { session })).ok, true);
  assert.equal((await s.req("admin_empty_trash", { session })).code, "reauth_required");
  assert.equal((await s.req("admin_set_config", { session, patch: { allowDevDelete: true } })).code, "reauth_required");
  assert.equal((await s.req("admin_lock_enroll", { session })).code, "reauth_required");
  assert.equal((await s.req("admin_reauth", { session, secret, code: c })).code, "lock_code_used");
  const next = totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000) + 1);
  assert.equal((await s.req("admin_reauth", { session, secret, code: next })).ok, true);
  assert.equal((await s.req("admin_empty_trash", { session })).ok, true);
  assert.equal((await s.req("admin_relock", { session })).ok, true);
  assert.equal((await s.req("admin_snapshot", { session })).code, "locked");
  s.done();
});

test("세션은 해제한 연결에 묶인다 — 그 연결이 끊기면 사라진다. 잠금 설정이 바뀌어도 사라진다", async () => {
  const secret = newTotpSecret();
  const store = otpStore(secret);
  const s = await setup(store);
  const holder = new TestClient(s.port); await holder.ready();
  const u = await holder.req("admin_unlock", { token: s.token, secret, code: code(secret) }) as any;
  assert.equal((await s.req("admin_snapshot", { session: u.session })).ok, true);
  holder.close();
  for (let i = 0; i < 100 && (await s.req("admin_snapshot", { session: u.session })).ok; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await s.req("admin_snapshot", { session: u.session })).code, "locked");

  const u2 = await s.req("admin_unlock", { secret, code: totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000) + 1) }) as any;
  assert.equal(u2.ok, true);
  store.state = { method: "hello", events: [] };
  assert.equal((await s.req("admin_snapshot", { session: u2.session })).code, "locked");
  s.done();
});

test("실패 대기: 5회째부터 30초에서 두 배씩, 10회를 넘으면 복구만. 성공하면 0으로. 가짜 성공 기록은 무시", async () => {
  const secret = newTotpSecret();
  const store = otpStore(secret);
  let now = 1_700_000_000_000;
  const m = new LockManager(store, async () => "verified", () => now);
  const owner = {};
  const fail = () => m.unlock(owner, { secret, code: wrong(secret, now) }, "");
  const good = () => m.unlock(owner, { secret, code: code(secret, now) }, "");
  for (let i = 0; i < 5; i++) assert.equal((await fail() as any).code, "lock_code_wrong");
  let r = await good() as any;
  assert.equal(r.code, "lock_wait");
  assert.equal(r.retryAt, now + 30_000);
  // 가짜 성공 기록으로는 횟수가 지워지지 않는다
  store.addEvent(`ok-${now + 1}-1-${"0".repeat(64)}`);
  assert.equal((await good() as any).code, "lock_wait");
  now += 30_000;
  assert.equal((await good() as any).ok, true);
  // 성공 뒤에는 다시 처음부터
  now += 30_000;
  for (let i = 0; i < 4; i++) assert.equal((await fail() as any).code, "lock_code_wrong");
  now += 1;
  assert.equal((await fail() as any).code, "lock_code_wrong"); // 5번째
  for (const wait of [30, 60, 120, 240, 480]) {
    assert.equal((await fail() as any).code, "lock_wait");
    now += wait * 1000;
    assert.equal((await fail() as any).code, "lock_code_wrong");
  }
  assert.equal((await fail() as any).code, "lock_wait"); // 10번째 뒤 960초
  now += 960_000;
  assert.equal((await fail() as any).code, "lock_recovery_only"); // 11번째
  now += 10 * 86_400_000;
  assert.equal((await good() as any).code, "lock_recovery_only");
});

test("10분 동안 touch가 없으면 세션이 끝나고, 다시 인증은 2분만 간다", async () => {
  const secret = newTotpSecret();
  let now = 1_700_000_000_000;
  const m = new LockManager(otpStore(secret), async () => "verified", () => now);
  const u = await m.unlock({}, { secret, code: code(secret, now) }, "") as any;
  now += IDLE_MS - 1;
  m.touch(u.session);
  now += IDLE_MS - 1;
  assert.equal(m.check(u.session, "session"), "ok");
  assert.equal((await m.reauth(u.session, { secret, code: code(secret, now) }, "") as any).ok, true);
  assert.equal(m.check(u.session, "fresh"), "ok");
  now += FRESH_MS;
  assert.equal(m.check(u.session, "fresh"), "reauth_required");
  now += IDLE_MS;
  assert.equal(m.check(u.session, "session"), "locked");
});

test("Windows 방법: Verified만 통과하고 확인 창은 한 번에 하나", async () => {
  for (const [result, expect] of [["canceled", "lock_hello_canceled"], ["unavailable", "lock_hello_unavailable"], ["failed", "lock_hello_failed"]] as const) {
    const store = new MemoryLockStore(); store.state = { method: "hello", events: [] };
    const s = await setup(store, async () => result);
    assert.equal((await s.req("admin_unlock")).code, expect);
    assert.equal((await s.req("admin_snapshot")).code, "locked");
    s.done();
  }
  let release!: (r: HelloResult) => void;
  const store = new MemoryLockStore(); store.state = { method: "hello", events: [] };
  const s = await setup(store, () => new Promise<HelloResult>((r) => { release = r; }));
  const first = s.req("admin_unlock");
  for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await s.req("admin_unlock")).code, "lock_busy");
  release("verified");
  const u = await first as any;
  assert.equal((await s.req("admin_snapshot", { session: u.session })).ok, true);
  s.done();
});

test("저장소를 읽지 못하거나 설정이 손상됐으면 잠긴 것으로 본다(fail-closed)", () => {
  const broken = new LockManager({ read: () => { throw new Error("x"); }, addEvent: () => {} }, async () => "verified");
  assert.equal(broken.check(undefined, "session"), "locked");
  assert.equal(broken.status(undefined).broken, true);
  const key = "HKLM\\SOFTWARE\\AgentUplink\\Lock\\S-1-5-21-1";
  const head = "HKEY_LOCAL_MACHINE\\SOFTWARE\\AgentUplink\\Lock\\S-1-5-21-1";
  assert.equal(parseLockQuery(`\r\n${head}\r\n    method    REG_SZ    otp\r\n`, key).broken, true);
  assert.equal(parseLockQuery(`\r\n${head}\r\n`, key).broken, true);
  const hash = "a".repeat(64);
  assert.deepEqual(parseLockQuery(`\r\n${head}\r\n    method    REG_SZ    otp\r\n    secretHash    REG_SZ    ${hash}\r\n\r\n${head}\\events\r\n\r\n${head}\\events\\f-1-ab\r\n\r\n${head}\\events\\ok-2-3-cd\r\n`, key), { method: "otp", secretHash: hash, events: ["f-1-ab", "ok-2-3-cd"] });
  assert.deepEqual(parseLockQuery(`\r\n${head}\r\n    method    REG_SZ    hello\r\n`, key), { method: "hello", events: [] });
});

test("명령별 필요한 증명과 Windows 결과 해석", () => {
  assert.equal(gateFor({ op: "admin_conn_status" }), "session");
  assert.equal(gateFor({ op: "admin_conn_create_invite" }), "fresh");
  assert.equal(gateFor({ op: "admin_send" }), "session");
  assert.equal(gateFor({ op: "admin_set_config" }), "fresh");
  assert.equal(helloResultOf("Verified\r\n"), "verified");
  assert.equal(helloResultOf("DeviceNotPresent"), "unavailable");
  assert.equal(helloResultOf("RetriesExhausted"), "failed");
  assert.equal(helloResultOf(""), "failed");
});

/** 흉내 낸 reg.exe: tree에 있는 키만 보이고, denied에 든 키를 물으면 "없음"과 같은 종료 코드 1을 낸다. */
function fakeReg(tree: string[], denied: string[] = []): RegistryLockStore {
  const exit1 = () => { throw Object.assign(new Error("reg"), { status: 1 }); };
  return new RegistryLockStore((file, args) => {
    if (file.endsWith("whoami.exe")) return '"pc\\me","S-1-5-21-1"';
    const key = args[1]!;
    if (denied.includes(key) || !tree.includes(key)) return exit1();
    const long = (k: string) => k.replace(/^HKLM/, "HKEY_LOCAL_MACHINE");
    return ["", long(key), ...tree.filter((k) => k.slice(0, k.lastIndexOf("\\")) === key).map(long), ""].join("\r\n");
  });
}

test("잠금 키: 없는 것이 확인될 때만 꺼짐, 있는데 읽지 못하면 잠긴 것으로 다룬다", { skip: process.platform !== "win32" }, () => {
  const soft = "HKLM\\SOFTWARE", app = soft + "\\AgentUplink", root = app + "\\Lock", mine = root + "\\S-1-5-21-1";
  const off = { method: null, events: [] };
  assert.deepEqual(fakeReg([soft]).read(), off, "한 번도 켠 적 없음");
  assert.deepEqual(fakeReg([soft, app, root]).read(), off, "껐거나 다른 사용자만 있음");
  for (const denied of [[mine], [root, mine], [app, root, mine], [soft, app, root, mine]]) {
    const store = fakeReg([soft, app, root, mine], denied);
    assert.throws(() => store.read());
    const m = new LockManager(store, async () => "ok" as HelloResult);
    assert.equal(m.check(undefined, "session"), "locked", denied.join());
  }
});
