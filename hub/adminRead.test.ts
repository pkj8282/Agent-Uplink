// 새 UI 채팅 1단계: 관리 열쇠로 이 PC의 모든 대화를 읽기만 한다(admin_read). 읽은 위치는 건드리지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "bbbbbbbb-0000-4000-8000-0000000000b2";

async function setup() {
  const t = await startTestHub({ dataDir: tempDir("uplink-aread-") });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const b = new Client(t.port); await b.ready(); await b.req("login", { uuid: B, name: "B" });
  const admin = new Client(t.port); await admin.ready();
  const done = () => { a.close(); b.close(); admin.close(); t.hub.stop(); };
  return { ...t, token, a, b, admin, done };
}

test("admin_read: 관리 열쇠가 없거나 틀리면 거절", async () => {
  const s = await setup();
  for (const token of [undefined, "x".repeat(64)]) {
    const r = await s.admin.req("admin_read", { token, channelId: "lobby" });
    assert.equal(r.ok, false); assert.equal(r.code, "admin_auth_failed");
  }
  s.done();
});

test("admin_read: 최근 글, before로 옛 글, after로 새 글만. more는 더 옛 글이 있는지", async () => {
  const s = await setup();
  for (let i = 1; i <= 5; i++) await s.a.req("send", { channelId: "lobby", text: "m" + i });
  const last = await s.admin.req("admin_read", { token: s.token, channelId: "lobby", limit: 2 });
  assert.equal(last.ok, true);
  assert.deepEqual(last.messages!.map((m) => m.text), ["m4", "m5"]);
  assert.equal((last as any).more, true);
  const older = await s.admin.req("admin_read", { token: s.token, channelId: "lobby", before: 4, limit: 10 });
  assert.deepEqual(older.messages!.map((m) => m.seq), [1, 2, 3]);
  assert.equal((older as any).more, false);
  await s.b.req("send", { channelId: "lobby", text: "m6" });
  const fresh = await s.admin.req("admin_read", { token: s.token, channelId: "lobby", after: 5 });
  assert.deepEqual(fresh.messages!.map((m) => m.text), ["m6"]);
  s.done();
});

test("admin_read: AI끼리 DM·참가 안 한 서버 채널도 읽고, 계정의 안 읽은 글은 그대로 남는다", async () => {
  const s = await setup();
  const dm = (await s.a.req("open_dm", { peer: "B" })).channelId!;
  await s.a.req("send", { channelId: dm, text: "비밀 DM" });
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  await s.a.req("send", { channelId: ch, text: "회의 글" });
  assert.deepEqual((await s.admin.req("admin_read", { token: s.token, channelId: dm })).messages!.map((m) => m.text), ["비밀 DM"]);
  assert.deepEqual((await s.admin.req("admin_read", { token: s.token, channelId: ch })).messages!.map((m) => m.text), ["회의 글"]);
  const unread = await s.b.req("check");
  assert.equal(unread.items!.some((i) => i.text === "비밀 DM"), true, "관리 앱이 읽어도 B의 안 읽은 글은 남는다");
  s.done();
});

test("admin_read: 없는 채널은 channel_not_found, limit은 1~500으로 자른다", async () => {
  const s = await setup();
  const r = await s.admin.req("admin_read", { token: s.token, channelId: "nope" });
  assert.equal(r.ok, false); assert.equal(r.code, "channel_not_found");
  for (let i = 1; i <= 3; i++) await s.a.req("send", { channelId: "lobby", text: "x" + i });
  assert.equal((await s.admin.req("admin_read", { token: s.token, channelId: "lobby", limit: 0 })).messages!.length, 3, "0이나 잘못된 값은 기본 50");
  assert.equal((await s.admin.req("admin_read", { token: s.token, channelId: "lobby", limit: 1 })).messages!.length, 1);
  s.done();
});
