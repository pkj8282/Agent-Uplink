// 채팅 5-2단계: 깨우기(Claude Code 소켓 전달). 기본 꺼짐, 계정(세션)이나 서버마다 켜고, 전체 끄기 스위치가 있다.
// Hub는 "지금 소켓으로 알릴 긴급 글"만 골라 준다(urgent_pending). 소켓에 쓰는 것은 그 세션의 MCP다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "bbbbbbbb-0000-4000-8000-0000000000b2";

async function setup(dataDir = tempDir("uplink-wake-")) {
  const t = await startTestHub({ dataDir });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const b = new Client(t.port); await b.ready(); await b.req("login", { uuid: B, name: "B" });
  const admin = new Client(t.port); await admin.ready();
  await admin.req("admin_set_config", { token, patch: { humanName: "Alex" } });
  const setWake = (wake: object) => admin.req("admin_set_config", { token, patch: { wake } });
  const urgent = (channelId: string, text: string) => admin.req("admin_send", { token, channelId, text, urgent: true });
  const pending = async (c: Client) => ((await c.req("urgent_pending")) as any).items as any[];
  const done = () => { a.close(); b.close(); admin.close(); t.hub.stop(); };
  return { ...t, token, a, b, admin, setWake, urgent, pending, done };
}

test("기본은 꺼짐: 긴급 글이 있어도 소켓으로 알릴 것이 없다", async () => {
  const s = await setup();
  const snap = await s.admin.req("admin_snapshot", { token: s.token });
  assert.deepEqual(snap.config!.wake, { allowed: true, accounts: [], servers: [] });
  await s.urgent("lobby", "멈추세요");
  assert.deepEqual(await s.pending(s.a), []);
  assert.equal(((await s.a.req("urgent_status")) as any).count, 1, "도구 결과 끝 알림(5-1)은 그대로");
  s.done();
});

test("계정(세션)마다 켠다: 켠 계정에만 안 읽은 긴급 글이 나오고, 읽으면 사라진다", async () => {
  const s = await setup();
  assert.equal((await s.setWake({ accounts: [A] })).ok, true);
  await s.urgent("lobby", "A만 깨움");
  const got = await s.pending(s.a);
  assert.deepEqual(got.map((i) => [i.text, i.urgent, i.human, i.fromName, i.channelLabel]), [["A만 깨움", true, true, "Alex", "main/lobby"]]);
  assert.deepEqual(await s.pending(s.b), [], "B는 꺼져 있음");
  await s.a.req("check");
  assert.deepEqual(await s.pending(s.a), [], "읽으면 사라진다");
  s.done();
});

test("서버마다 켠다(로비는 'lobby'): 그 서버 채널의 긴급 글만, 참가한 계정에게만", async () => {
  const s = await setup();
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  await s.setWake({ servers: [sv] });
  await s.urgent(ch, "회의 채널 긴급");
  await s.urgent("lobby", "로비 긴급");
  assert.deepEqual((await s.pending(s.a)).map((i) => i.text), ["회의 채널 긴급"]);
  assert.deepEqual(await s.pending(s.b), [], "B는 그 서버에 참가하지 않음");
  await s.setWake({ servers: ["lobby"] });
  assert.deepEqual((await s.pending(s.b)).map((i) => i.text), ["로비 긴급"]);
  s.done();
});

test("전체 끄기 스위치: 켜 둔 계정·서버가 있어도 아무것도 알리지 않고, 다시 켜면 돌아온다. 다시 켜도 남는다", async () => {
  const dir = tempDir("uplink-wake-");
  const s = await setup(dir);
  await s.setWake({ accounts: [A] });
  await s.urgent("lobby", "끄기 시험");
  await s.setWake({ allowed: false });
  assert.deepEqual(await s.pending(s.a), []);
  const cfg = (await s.admin.req("admin_snapshot", { token: s.token })).config!.wake;
  assert.deepEqual(cfg, { allowed: false, accounts: [A], servers: [] }, "끄기는 켜 둔 목록을 지우지 않는다");
  s.done();
  const s2 = await setup(dir);
  assert.deepEqual((await s2.admin.req("admin_snapshot", { token: s2.token })).config!.wake, { allowed: false, accounts: [A], servers: [] });
  await s2.setWake({ allowed: true });
  assert.deepEqual((await s2.pending(s2.a)).map((i) => i.text), ["끄기 시험"]);
  s2.done();
});

test("깨우기 설정 검사: 잘못된 값은 거절, 로그인 안 한 연결은 urgent_pending 불가", async () => {
  const s = await setup();
  for (const wake of [{ allowed: "yes" }, { accounts: "x" }, { accounts: ["../x"] }, { servers: [1] }, { accounts: Array.from({ length: 501 }, (_, i) => `a${i}`) }]) {
    const r = await s.setWake(wake);
    assert.equal(r.ok, false, JSON.stringify(wake)); assert.equal(r.code, "config_wake_invalid");
  }
  const anon = new Client(s.port); await anon.ready();
  assert.equal((await anon.req("urgent_pending")).ok, false);
  anon.close();
  s.done();
});
