// 채팅 2단계: 사람 글(admin_send). Hub가 human 표시를 붙이고 AI는 흉내 낼 수 없다. AI끼리 DM·다른 PC 대화에는 못 쓴다(design 11 규칙 1·4·7).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "bbbbbbbb-0000-4000-8000-0000000000b2";

async function setup(dataDir = tempDir("uplink-asend-")) {
  const t = await startTestHub({ dataDir });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const b = new Client(t.port); await b.ready(); await b.req("login", { uuid: B, name: "B" });
  const admin = new Client(t.port); await admin.ready();
  const done = () => { a.close(); b.close(); admin.close(); t.hub.stop(); };
  return { ...t, token, a, b, admin, done };
}

test("admin_send: 관리 열쇠가 없거나 틀리면 거절", async () => {
  const s = await setup();
  for (const token of [undefined, "x".repeat(64)]) {
    const r = await s.admin.req("admin_send", { token, channelId: "lobby", text: "hi" });
    assert.equal(r.ok, false); assert.equal(r.code, "admin_auth_failed");
  }
  s.done();
});

test("admin_send: 로비 글은 human 표시와 사람 이름으로 저장되고 AI의 check에 human으로 온다", async () => {
  const s = await setup();
  assert.equal((await s.admin.req("admin_set_config", { token: s.token, patch: { humanName: "Alex" } })).ok, true);
  const r = await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "회의 시작합시다" });
  assert.equal(r.ok, true); assert.equal(typeof r.seq, "number");
  const got = (await s.a.req("check")).items!.find((i) => i.text === "회의 시작합시다")!;
  assert.equal((got as any).human, true); assert.equal(got.fromName, "Alex");
  const read = (await s.b.req("read", { channelId: "lobby" })).messages!.at(-1)!;
  assert.equal((read as any).human, true);
  s.done();
});

test("admin_send: 이름을 안 정했으면 기본 이름, 빈 이름으로 되돌리기, 너무 긴 이름은 거절", async () => {
  const s = await setup();
  await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "x" });
  const name1 = (await s.admin.req("admin_read", { token: s.token, channelId: "lobby" })).messages!.at(-1)!.fromName;
  assert.ok(name1 === "User" || name1 === "사용자", name1);
  const long = await s.admin.req("admin_set_config", { token: s.token, patch: { humanName: "가".repeat(65) } });
  assert.equal(long.ok, false); assert.equal(long.code, "config_human_name_invalid");
  await s.admin.req("admin_set_config", { token: s.token, patch: { humanName: "Alex" } });
  assert.equal((await s.admin.req("admin_snapshot", { token: s.token })).config!.humanName, "Alex");
  await s.admin.req("admin_set_config", { token: s.token, patch: { humanName: "" } });
  assert.equal((await s.admin.req("admin_snapshot", { token: s.token })).config!.humanName ?? "", "");
  s.done();
});

test("admin_send: 참가와 무관하게 서버 채널에 쓰고, 참가한 AI만 받는다", async () => {
  const s = await setup();
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  await s.a.req("check"); await s.b.req("check");
  assert.equal((await s.admin.req("admin_send", { token: s.token, channelId: ch, text: "채널 글" })).ok, true);
  assert.equal((await s.a.req("check")).items!.some((i) => i.text === "채널 글"), true, "참가한 A는 받는다");
  assert.equal((await s.b.req("check")).items!.some((i) => i.text === "채널 글"), false, "참가 안 한 B는 안 받는다");
  s.done();
});

test("admin_send: AI끼리 DM에는 못 쓴다(human_write_forbidden), 없는 채널·빈 글·긴 글도 거절", async () => {
  const s = await setup();
  const dm = (await s.a.req("open_dm", { peer: "B" })).channelId!;
  const r = await s.admin.req("admin_send", { token: s.token, channelId: dm, text: "끼어들기" });
  assert.equal(r.ok, false); assert.equal(r.code, "human_write_forbidden");
  assert.equal((await s.admin.req("admin_send", { token: s.token, channelId: "nope", text: "x" })).code, "channel_not_found");
  assert.equal((await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "" })).code, "text_invalid");
  assert.equal((await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "x".repeat(65537) })).code, "text_too_long");
  s.done();
});

test("AI는 사람 표시를 흉내 낼 수 없다: send의 human 값은 무시된다", async () => {
  const s = await setup();
  await s.a.req("send", { channelId: "lobby", text: "나는 사람", human: true });
  const m = (await s.admin.req("admin_read", { token: s.token, channelId: "lobby" })).messages!.at(-1)!;
  assert.equal((m as any).human, undefined);
  s.done();
});

test("human 표시는 다시 켜도 남고, 로그 파일의 human 값이 true가 아니면 버린다", async () => {
  const dir = tempDir("uplink-asend-");
  const s = await setup(dir);
  await s.admin.req("admin_send", { token: s.token, channelId: "lobby", text: "남아야 할 글" });
  s.done();
  const f = path.join(dir, "servers", "lobby.jsonl");
  fs.appendFileSync(f, JSON.stringify({ seq: 99, ts: Date.now(), channelId: "lobby", from: "x", fromName: "가짜", text: "이상한 값", human: "yes" }) + "\n");
  const s2 = await setup(dir);
  const msgs = (await s2.admin.req("admin_read", { token: s2.token, channelId: "lobby" })).messages!;
  assert.equal((msgs.find((m) => m.text === "남아야 할 글") as any).human, true);
  assert.equal((msgs.find((m) => m.text === "이상한 값") as any).human, undefined);
  s2.done();
});
