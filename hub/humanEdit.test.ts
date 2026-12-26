// 채팅 3단계: 사람 글 고치기·지우기(design 11 규칙 5). 내가 쓴 사람 글만, 고치면 수정됨, 지우면 휴지통. 그때마다 채널의 AI에게 알림 글 하나.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";

async function setup(dataDir = tempDir("uplink-hedit-")) {
  const t = await startTestHub({ dataDir });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const admin = new Client(t.port); await admin.ready();
  await admin.req("admin_set_config", { token, patch: { humanName: "Alex" } });
  const say = async (text: string) => (await admin.req("admin_send", { token, channelId: "lobby", text })).seq!;
  const read = async () => (await admin.req("admin_read", { token, channelId: "lobby" })).messages! as any[];
  const done = () => { a.close(); admin.close(); t.hub.stop(); };
  return { ...t, token, a, admin, say, read, done };
}

test("고치기: 글이 바뀌고 editedAt이 붙고, AI에게 원래 글 앞부분과 새 글이 담긴 알림이 한 번 간다", async () => {
  const s = await setup();
  const seq = await s.say("내일 10시에 회의합니다");
  await s.a.req("check");
  const r = await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq, text: "내일 11시에 회의합니다" });
  assert.equal(r.ok, true);
  const m = (await s.read()).find((x) => x.seq === seq);
  assert.equal(m.text, "내일 11시에 회의합니다"); assert.equal(typeof m.editedAt, "number"); assert.equal(m.human, true);
  const items = (await s.a.req("check")).items! as any[];
  assert.equal(items.length, 1);
  assert.equal(items[0].human, true);
  assert.deepEqual([items[0].ref.kind, items[0].ref.seq, items[0].ref.quote, items[0].text], ["edit", seq, "내일 10시에 회의합니다", "내일 11시에 회의합니다"]);
  s.done();
});

test("고치기·지우기는 사람 글만: AI 글·알림 글·없는 번호는 거절", async () => {
  const s = await setup();
  const aiSeq = (await s.a.req("send", { channelId: "lobby", text: "AI 글" })).seq!;
  const mine = await s.say("사람 글");
  await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq: mine, text: "고침" });
  const noticeSeq = (await s.read()).at(-1).seq;
  for (const seq of [aiSeq, noticeSeq]) {
    assert.equal((await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq, text: "x" })).code, "human_edit_forbidden");
    assert.equal((await s.admin.req("admin_delete_message", { token: s.token, channelId: "lobby", seq })).code, "human_edit_forbidden");
  }
  assert.equal((await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq: 999, text: "x" })).code, "message_not_found");
  assert.equal((await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq: mine, text: "" })).code, "text_invalid");
  assert.equal((await s.admin.req("admin_edit", { token: "x".repeat(64), channelId: "lobby", seq: mine, text: "y" })).code, "admin_auth_failed");
  s.done();
});

test("지우기: 글이 휴지통으로 가고 AI에게 지웠다는 알림, 되살리면 같은 번호로 돌아오고 되살렸다는 알림", async () => {
  const s = await setup();
  await s.say("앞 글");
  const seq = await s.say("지울 글입니다");
  await s.say("뒤 글");
  await s.a.req("check");
  assert.equal((await s.admin.req("admin_delete_message", { token: s.token, channelId: "lobby", seq })).ok, true);
  assert.equal((await s.read()).some((x) => x.seq === seq), false);
  const del = ((await s.a.req("check")).items! as any[])[0];
  assert.deepEqual([del.ref.kind, del.ref.seq, del.ref.quote, del.text], ["delete", seq, "지울 글입니다", ""]);
  const item = (await s.admin.req("admin_snapshot", { token: s.token })).trash!.find((t) => t.kind === ("message" as any))!;
  assert.equal(item.name, "지울 글입니다"); assert.equal(item.restorable, true); assert.equal(item.serverName, "main/lobby");
  assert.equal((await s.admin.req("admin_restore_trash", { token: s.token, trashId: item.id })).ok, true);
  const back = (await s.read()).find((x) => x.seq === seq);
  assert.equal(back.text, "지울 글입니다"); assert.equal(back.human, true);
  const res = ((await s.a.req("check")).items! as any[])[0];
  assert.deepEqual([res.ref.kind, res.ref.seq, res.text], ["restore", seq, "지울 글입니다"]);
  assert.equal((await s.admin.req("admin_snapshot", { token: s.token })).trash!.length, 0);
  s.done();
});

test("고친 글·지운 글은 다시 켜도 그대로, 휴지통 비우기는 지운 글을 영영 지운다", async () => {
  const dir = tempDir("uplink-hedit-");
  const s = await setup(dir);
  const e = await s.say("고칠 글");
  const d = await s.say("지울 글");
  await s.admin.req("admin_edit", { token: s.token, channelId: "lobby", seq: e, text: "고친 글" });
  await s.admin.req("admin_delete_message", { token: s.token, channelId: "lobby", seq: d });
  s.done();
  const s2 = await setup(dir);
  const msgs = await s2.read();
  assert.equal(msgs.find((x) => x.seq === e).text, "고친 글");
  assert.equal(msgs.some((x) => x.seq === d), false);
  assert.equal((await s2.admin.req("admin_empty_trash", { token: s2.token })).ok, true);
  assert.equal((await s2.admin.req("admin_snapshot", { token: s2.token })).trash!.length, 0);
  s2.done();
});

test("채널이 지워진 뒤에는 지운 글을 되살릴 수 없다(아무것도 바뀌지 않음)", async () => {
  const s = await setup();
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  const seq = (await s.admin.req("admin_send", { token: s.token, channelId: ch, text: "채널 글" })).seq!;
  await s.admin.req("admin_delete_message", { token: s.token, channelId: ch, seq });
  await s.admin.req("admin_delete_channel", { token: s.token, channelId: ch });
  const item = (await s.admin.req("admin_snapshot", { token: s.token })).trash!.find((t) => t.kind === ("message" as any))!;
  const r = await s.admin.req("admin_restore_trash", { token: s.token, trashId: item.id });
  assert.equal(r.ok, false); assert.equal(r.code, "message_channel_missing");
  assert.ok((await s.admin.req("admin_snapshot", { token: s.token })).trash!.some((t) => t.id === item.id));
  s.done();
});
