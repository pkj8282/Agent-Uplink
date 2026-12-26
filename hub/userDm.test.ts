// 채팅 DM 1단계: 사용자(사람) ↔ AI DM. 결정 D1(둘 다 건다, 긴급은 사람만)·D2(AI 하나당 하나)·D5(깨우기는 계정 설정만)·D6(이 PC 안만)·D7(지우기는 사람만).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const B = "bbbbbbbb-0000-4000-8000-0000000000b2";

async function setup(dataDir = tempDir("uplink-udm-")) {
  const t = await startTestHub({ dataDir });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const b = new Client(t.port); await b.ready(); await b.req("login", { uuid: B, name: "B" });
  const admin = new Client(t.port); await admin.ready();
  await admin.req("admin_set_config", { token, patch: { humanName: "Alex" } });
  const open = async (uuid = A) => (await admin.req("admin_open_dm", { token, uuid })) as any;
  const send = (channelId: string, text: string, extra: object = {}) => admin.req("admin_send", { token, channelId, text, ...extra });
  const close = () => { a.close(); b.close(); admin.close(); };
  const done = () => { close(); t.hub.stop(); };
  return { ...t, token, a, b, admin, open, send, close, done };
}

test("admin_open_dm: 열쇠가 필요하고, 없는 계정은 거절", async () => {
  const s = await setup();
  assert.equal((await s.admin.req("admin_open_dm", { token: "x".repeat(64), uuid: A })).code, "admin_auth_failed");
  assert.equal((await s.admin.req("admin_open_dm", { token: s.token, uuid: "없는-계정" })).code, "account_not_found");
  assert.equal((await s.admin.req("admin_open_dm", { token: s.token })).code, "account_not_found");
  s.done();
});

test("사람이 열든 AI가 열든 AI 하나당 사용자 DM은 하나(D1·D2), 사람은 계정이 아니다", async () => {
  const s = await setup();
  const r = await s.open();
  assert.equal(r.ok, true);
  assert.equal((await s.open()).channelId, r.channelId, "다시 열어도 같은 DM");
  assert.equal((await s.a.req("open_dm", { peer: "@user" })).channelId, r.channelId, "AI가 열어도 같은 DM");
  const viaAi = await s.b.req("open_dm", { peer: "@user" });
  assert.equal(viaAi.ok, true); assert.notEqual(viaAi.channelId, r.channelId, "AI마다 따로");
  const dms = (await s.a.req("list_dms")).dms as any[];
  assert.deepEqual(dms.map((d) => [d.peer, d.peerName, d.channelId, d.peerOnline]), [["@user", "Alex", r.channelId, false]]);
  assert.match(dms[0].peerDescription, /urgent_request/);
  const accounts = ((await s.a.req("list_accounts")).accounts as any[]).map((x) => x.uuid);
  assert.equal(accounts.includes("@user"), false, "유령 계정 없음");
  const snap: any = await s.admin.req("admin_snapshot", { token: s.token });
  assert.equal(snap.snapshotAccounts.some((x: any) => x.uuid === "@user"), false);
  assert.deepEqual(snap.snapshotDms.find((d: any) => d.channelId === r.channelId).members, [A, "@user"]);
  s.done();
});

test("사람 글은 그 AI에게만 사람 표시로 간다 — 다른 AI는 받지도 읽지도 못한다", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  await s.a.req("check"); await s.b.req("check");
  assert.equal((await s.send(channelId, "A에게만")).ok, true);
  const got = ((await s.a.req("check")).items as any[]).find((i) => i.text === "A에게만");
  assert.deepEqual([got.human, got.fromName, got.channelKind], [true, "Alex", "dm"]);
  assert.equal(((await s.b.req("check")).items as any[]).some((i) => i.text === "A에게만"), false);
  assert.equal((await s.b.req("read", { channelId })).ok, false);
  assert.equal((await s.b.req("send", { channelId, text: "끼어들기" })).ok, false);
  s.done();
});

test("AI는 일반 글을 자유롭게 쓰고, 긴급은 요청만 — 사람이 같은 DM에서 올린다(D1)", async () => {
  const s = await setup();
  const { channelId } = await s.a.req("open_dm", { peer: "@user" }) as any;
  assert.equal((await s.a.req("send", { channelId, text: "진행 보고입니다" })).ok, true);
  const req = await s.a.req("send", { channelId, text: "확인 부탁드립니다", urgentRequest: true });
  assert.equal(req.ok, true);
  const msgs = (await s.admin.req("admin_read", { token: s.token, channelId })).messages as any[];
  assert.deepEqual(msgs.map((m) => [m.text, !!m.human, !!m.urgent, !!m.urgentRequest]), [
    ["진행 보고입니다", false, false, false], ["확인 부탁드립니다", false, false, true],
  ]);
  const raised = await s.admin.req("admin_raise", { token: s.token, channelId, seq: msgs[1].seq });
  assert.equal(raised.ok, true);
  const last = ((await s.admin.req("admin_read", { token: s.token, channelId })).messages as any[]).at(-1);
  assert.deepEqual([last.human, last.urgent, last.ref.kind], [true, true, "raise"]);
  s.done();
});

test("사람의 긴급 글·고치기·지우기가 사용자 DM에서도 된다(이 PC 안 대화)", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  await s.a.req("check");
  assert.equal((await s.send(channelId, "지금 멈춰", { urgent: true })).ok, true);
  assert.equal(((await s.a.req("urgent_status")) as any).count, 1);
  assert.equal(((await s.b.req("urgent_status")) as any).count, 0, "다른 AI의 긴급 수에는 안 들어간다");
  const w = await s.send(channelId, "오타 잇음");
  assert.equal((await s.admin.req("admin_edit", { token: s.token, channelId, seq: w.seq, text: "오타 있음" })).ok, true);
  assert.equal((await s.admin.req("admin_delete_message", { token: s.token, channelId, seq: w.seq })).ok, true);
  s.done();
});

test("AI끼리 DM에는 여전히 사람이 못 쓴다", async () => {
  const s = await setup();
  const { channelId } = await s.a.req("open_dm", { peer: B }) as any;
  assert.equal((await s.send(channelId, "끼어들기")).code, "human_write_forbidden");
  s.done();
});

test("연결 계정(다른 PC와 이어짐)은 사용자 DM을 못 연다(D6)", async () => {
  const s = await setup();
  s.hub.setConnStatusSource({ hasLiveConnection: () => true });
  const k = new Client(s.port); await k.ready();
  assert.equal((await k.req("login", { uuid: "conn-1", area: "connection" })).ok, true);
  assert.equal((await k.req("open_dm", { peer: "@user" })).code, "dm_user_local_only");
  assert.equal((await s.admin.req("admin_open_dm", { token: s.token, uuid: "conn-1" })).code, "dm_user_local_only");
  k.close(); s.done();
});

test("Hub를 다시 켜도 사용자 DM이 남고, 사람 계정(유령)은 생기지 않는다", async () => {
  const dataDir = tempDir("uplink-udm-restart-");
  const s = await setup(dataDir);
  const { channelId } = await s.open();
  await s.send(channelId, "다시 켜기 전");
  s.done();
  assert.equal(fs.existsSync(path.join(dataDir, "accounts", "@user.json")), false);
  const t = await startTestHub({ dataDir });
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  assert.equal(((await a.req("list_dms")).dms as any[])[0].channelId, channelId);
  assert.equal(((await a.req("read", { channelId })).messages as any[]).at(-1).text, "다시 켜기 전");
  assert.equal(((await a.req("list_accounts")).accounts as any[]).some((x) => x.uuid === "@user"), false);
  assert.equal(fs.existsSync(path.join(dataDir, "accounts", "@user.json")), false);
  a.close(); t.hub.stop();
});

test("사용자 DM 지우기는 사람만(D7): 휴지통으로 가고 되살리면 돌아온다, AI는 지울 길이 없다", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  await s.send(channelId, "남길 글");
  await s.admin.req("admin_set_config", { token: s.token, patch: { allowDevDelete: true } });
  assert.equal((await s.a.req("delete_channel", { channelId })).ok, false, "AI의 채널 지우기로는 안 지워진다");
  assert.equal((await s.admin.req("admin_delete_dm", { token: s.token, channelId })).ok, true);
  assert.deepEqual((await s.a.req("list_dms")).dms, []);
  const item = ((await s.admin.req("admin_snapshot", { token: s.token })).trash as any[]).find((t) => t.kind === "dm");
  assert.deepEqual([item.name, item.restorable], ["A ↔ Alex", true]);
  assert.equal((await s.admin.req("admin_restore_trash", { token: s.token, trashId: item.id })).ok, true);
  assert.equal(((await s.a.req("list_dms")).dms as any[])[0].channelId, channelId);
  assert.equal(((await s.a.req("read", { channelId })).messages as any[])[0].text, "남길 글");
  const snap: any = await s.admin.req("admin_snapshot", { token: s.token });
  assert.equal(snap.snapshotAccounts.some((x: any) => x.uuid === "@user"), false, "되살리기도 유령 계정을 만들지 않는다");
  s.done();
});

test("AI 계정을 지우면 사용자 DM도 같이 휴지통으로, 계정을 되살리면 DM도 돌아온다", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  await s.send(channelId, "계정과 함께");
  s.a.close();
  assert.equal((await s.admin.req("admin_delete_account", { token: s.token, uuid: A })).ok, true);
  let snap: any = await s.admin.req("admin_snapshot", { token: s.token });
  assert.equal(snap.snapshotDms.some((d: any) => d.channelId === channelId), false);
  const item = snap.trash.find((t: any) => t.kind === "account");
  const r: any = await s.admin.req("admin_restore_trash", { token: s.token, trashId: item.id });
  assert.equal(r.ok, true); assert.equal(r.restored.dmsRestored, 1); assert.equal(r.restored.dmsLeft, 0);
  snap = await s.admin.req("admin_snapshot", { token: s.token });
  assert.deepEqual(snap.snapshotDms.find((d: any) => d.channelId === channelId).members, [A, "@user"]);
  assert.equal(snap.snapshotAccounts.some((x: any) => x.uuid === "@user"), false);
  s.b.close(); s.admin.close(); s.hub.stop();
});

test("깨우기(D5): 사용자 DM의 긴급 글은 그 AI 계정의 깨우기가 켜졌을 때만", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  const pending = async () => ((await s.a.req("urgent_pending")) as any).items as any[];
  await s.send(channelId, "급함", { urgent: true });
  assert.deepEqual(await pending(), [], "기본 꺼짐");
  await s.admin.req("admin_set_config", { token: s.token, patch: { wake: { servers: ["lobby"] } } });
  assert.deepEqual(await pending(), [], "서버 설정으로는 DM이 깨우지 않는다");
  await s.admin.req("admin_set_config", { token: s.token, patch: { wake: { accounts: [A], servers: [] } } });
  assert.deepEqual((await pending()).map((i) => [i.text, i.channelKind]), [["급함", "dm"]]);
  s.done();
});

test("DM 이름표는 사람·AI 이름을 따라간다 — 옛 이름이 남지 않는다(DM 2단계)", async () => {
  const dataDir = tempDir("uplink-udm-label-");
  const s = await setup(dataDir);
  const { channelId } = await s.open();
  await s.a.req("check");
  const label = async () => {
    await s.send(channelId, `이름표 ${Date.now()}`);
    return ((await s.a.req("check")).items as any[]).at(-1).channelLabel;
  };
  assert.equal(await label(), "A-Alex");
  await s.admin.req("admin_set_config", { token: s.token, patch: { humanName: "나익스" } });
  assert.equal(await label(), "A-나익스", "사람 이름을 바꾸면");
  await s.a.req("set_name", { name: "구현" });
  assert.equal(await label(), "구현-나익스", "AI 이름을 바꾸면");
  const snap: any = await s.admin.req("admin_snapshot", { token: s.token });
  assert.equal(snap.snapshotDms.find((d: any) => d.channelId === channelId).label, "구현-나익스");
  s.done();
  const idx = JSON.parse(fs.readFileSync(path.join(dataDir, "dm", "index.json"), "utf8"));
  assert.equal(idx[channelId].label, "구현-나익스", "디스크에도");
});

test("지운 계정 자리에 같은 id의 연결 계정이 생긴 뒤 되살려도, 그 계정은 사용자 DM을 받지도 읽지도 쓰지도 못한다(D6 이중 방어)", async () => {
  const s = await setup();
  const { channelId } = await s.open();
  s.a.close();
  assert.equal((await s.admin.req("admin_delete_account", { token: s.token, uuid: A })).ok, true);
  s.hub.setConnStatusSource({ hasLiveConnection: () => true });
  const k = new Client(s.port); await k.ready();
  assert.equal((await k.req("login", { uuid: A, area: "connection" })).ok, true);
  const item = ((await s.admin.req("admin_snapshot", { token: s.token })) as any).trash.find((t: any) => t.kind === "account");
  assert.equal((await s.admin.req("admin_restore_trash", { token: s.token, trashId: item.id })).ok, true);
  await k.req("check");
  await s.send(channelId, "연결 계정에게는 안 감");
  assert.equal((((await k.req("check")).items as any[]) ?? []).some((i) => i.text === "연결 계정에게는 안 감"), false);
  assert.equal((await k.req("read", { channelId })).code, "channel_forbidden");
  assert.equal((await k.req("send", { channelId, text: "x" })).code, "channel_forbidden");
  k.close(); s.b.close(); s.admin.close(); s.hub.stop();
});

test("사람의 안 읽은 수(3단계, D4): AI 글만 세고, 긴급 요청이 있으면 표시, 읽음 표시는 앞으로만", async () => {
  const dataDir = tempDir("uplink-udm-unread-");
  const s = await setup(dataDir);
  const { channelId } = await s.open();
  const unread = async () => (((await s.admin.req("admin_snapshot", { token: s.token })) as any).userDmUnread ?? {})[channelId];
  assert.deepEqual(await unread(), { count: 0, request: false }, "새 DM은 0");
  await s.send(channelId, "내 글은 안 센다");
  await s.a.req("send", { channelId, text: "보고 1" });
  await s.a.req("send", { channelId, text: "보고 2" });
  assert.deepEqual(await unread(), { count: 2, request: false });
  const r = await s.a.req("send", { channelId, text: "확인 부탁", urgentRequest: true });
  assert.deepEqual(await unread(), { count: 3, request: true });
  assert.equal((await s.admin.req("admin_mark_read", { token: s.token, channelId, seq: r.seq })).ok, true);
  assert.deepEqual(await unread(), { count: 0, request: false }, "읽으면 0");
  assert.equal((await s.admin.req("admin_mark_read", { token: s.token, channelId, seq: 1 })).ok, true);
  assert.deepEqual(await unread(), { count: 0, request: false }, "옛 번호로 되돌아가지 않는다");
  assert.equal((await s.admin.req("admin_mark_read", { token: s.token, channelId, seq: 1e9 })).ok, true, "끝을 넘는 번호는 끝으로");
  await s.a.req("send", { channelId, text: "새 글" });
  assert.deepEqual(await unread(), { count: 1, request: false }, "끝을 넘겨 적어도 다음 글은 센다");
  const aiDm = (await s.a.req("open_dm", { peer: B })).channelId;
  assert.equal((await s.admin.req("admin_mark_read", { token: s.token, channelId: aiDm, seq: 1 })).code, "dm_not_found", "AI끼리 DM은 안 됨");
  assert.equal((await s.admin.req("admin_mark_read", { token: "x".repeat(64), channelId, seq: 1 })).code, "admin_auth_failed");
  s.done();
  const t = await startTestHub({ dataDir });
  const admin = new Client(t.port); await admin.ready();
  const snap: any = await admin.req("admin_snapshot", { token: s.token });
  assert.deepEqual(snap.userDmUnread[channelId], { count: 1, request: false }, "다시 켜도 위치가 남는다");
  admin.close(); t.hub.stop();
});
