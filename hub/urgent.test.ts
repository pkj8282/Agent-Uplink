// 채팅 5-1단계: 긴급(design 11 규칙 6). 긴급 표시는 사람만, AI는 긴급 요청 글, 사람이 그 요청을 긴급으로 올린다. AI는 안 읽은 긴급 글 수를 묻는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "bbbbbbbb-0000-4000-8000-0000000000b2";

async function setup(dataDir = tempDir("uplink-urgent-")) {
  const t = await startTestHub({ dataDir });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const b = new Client(t.port); await b.ready(); await b.req("login", { uuid: B, name: "B" });
  const admin = new Client(t.port); await admin.ready();
  await admin.req("admin_set_config", { token, patch: { humanName: "Alex" } });
  const count = async (c: Client) => (await c.req("urgent_status")) as any;
  const done = () => { a.close(); b.close(); admin.close(); t.hub.stop(); };
  return { ...t, token, a, b, admin, count, done };
}

test("사람의 긴급 글: 긴급 표시가 붙고, AI의 안 읽은 긴급 글 수가 늘고, check로 읽으면 0", async () => {
  const s = await setup();
  await s.a.req("check");
  assert.equal((await s.count(s.a)).count, 0);
  const r = await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "지금 배포 멈추세요", urgent: true });
  assert.equal(r.ok, true, r.code);
  assert.deepEqual([(await s.count(s.a)).ok, (await s.count(s.a)).count], [true, 1]);
  const item = ((await s.a.req("check")).items as any[]).find((i) => i.text === "지금 배포 멈추세요");
  assert.deepEqual([item.urgent, item.human], [true, true]);
  assert.equal((await s.count(s.a)).count, 0, "읽으면 0");
  assert.equal((await s.count(s.b)).count, 1, "B는 아직 안 읽음");
  s.done();
});

test("AI는 긴급 표시를 붙일 수 없고, 긴급 요청 표시만 붙인다(긴급 글 수에는 안 들어감)", async () => {
  const s = await setup();
  await s.b.req("check");
  await s.a.req("send", { channelId: "lobby", text: "긴급인 척", urgent: true });
  await s.a.req("send", { channelId: "lobby", text: "서버가 꺼졌습니다. 사람 확인이 필요합니다.", urgentRequest: true });
  const msgs = (await s.admin.req("admin_read", { token: s.token, channelId: "lobby" })).messages as any[];
  assert.equal(msgs.find((m) => m.text === "긴급인 척").urgent, undefined);
  assert.equal(msgs.find((m) => m.text.startsWith("서버가 꺼졌습니다")).urgentRequest, true);
  assert.equal((await s.count(s.b)).count, 0);
  s.done();
});

test("사람이 긴급 요청을 올리면 요청 내용이 사람 긴급 글로 한 번 가고, 두 번은 못 올린다. 요청이 아닌 글은 못 올린다", async () => {
  const s = await setup();
  await s.b.req("check");
  const seq = (await s.a.req("send", { channelId: "lobby", text: "DB가 가득 찼습니다", urgentRequest: true })).seq!;
  const plain = (await s.a.req("send", { channelId: "lobby", text: "보통 글" })).seq!;
  const r = await s.admin.req("admin_raise", { token: s.token, channelId: "lobby", seq });
  assert.equal(r.ok, true, r.code);
  assert.equal((await s.count(s.b)).count, 1);
  const raised = ((await s.b.req("check")).items as any[]).find((i) => i.ref?.kind === "raise");
  assert.deepEqual([raised.human, raised.urgent, raised.text, raised.ref.seq, raised.ref.name, raised.fromName], [true, true, "DB가 가득 찼습니다", seq, "A", "Alex"]);
  assert.equal((await s.admin.req("admin_raise", { token: s.token, channelId: "lobby", seq })).code, "already_raised");
  assert.equal((await s.admin.req("admin_raise", { token: s.token, channelId: "lobby", seq: plain })).code, "raise_forbidden");
  assert.equal((await s.admin.req("admin_raise", { token: "x".repeat(64), channelId: "lobby", seq })).code, "admin_auth_failed");
  s.done();
});

test("안 읽은 긴급 글 수는 볼 수 있는 대화만 세고, 다시 켜도 남는다", async () => {
  const dir = tempDir("uplink-urgent-");
  const s = await setup(dir);
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  await s.a.req("check"); await s.b.req("check");
  await s.admin.req("admin_send", { token: s.token, channelId: ch, text: "회의실 긴급", urgent: true });
  assert.equal((await s.count(s.a)).count, 1, "참가한 A");
  assert.equal((await s.count(s.b)).count, 0, "참가 안 한 B는 그 채널 글을 받지 않는다");
  s.done();
  const s2 = await setup(dir);
  assert.equal((await s2.count(s2.a)).count, 1, "다시 켜도 남는다");
  s2.done();
});

test("urgent_status는 로그인한 계정만", async () => {
  const t = await startTestHub({ dataDir: tempDir("uplink-urgent-") });
  const c = new Client(t.port); await c.ready();
  assert.equal((await c.req("urgent_status")).ok, false);
  c.close(); t.hub.stop();
});
