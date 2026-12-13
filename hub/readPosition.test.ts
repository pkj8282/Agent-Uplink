// 읽은 위치 방식(v3.2): 글은 채널에 하나만 있고 계정은 "몇 번까지 읽었다"만 기억한다.
// 지운 글은 안 읽은 사람에게도 안 보이고(사용자 규칙), 되살리면 안 읽은 곳부터 이어진다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient, tempDir } from "./testing.js";

async function login(port: number, uuid: string, name = uuid) {
  const c = new TestClient(port);
  await c.ready();
  assert.equal((await c.req("login", { uuid, name })).ok, true);
  return c;
}
const texts = (r: any) => (r.items ?? []).map((i: any) => i.text);
async function admin(t: { port: number; dataDir: string }) {
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const c = new TestClient(t.port); await c.ready();
  return { c, req: (op: string, p: object = {}) => c.req(op, { token, ...p }) as Promise<any> };
}
type Admin = Awaited<ReturnType<typeof admin>>;
const trashOf = async (adm: Admin, kind: string) => (await adm.req("admin_snapshot")).trash.find((x: any) => x.kind === kind);
async function restore(adm: Admin, kind: string) {
  const r = await adm.req("admin_restore_trash", { trashId: (await trashOf(adm, kind)).id });
  assert.equal(r.ok, true);
}
const stateOf = (dir: string, uuid: string) => JSON.parse(fs.readFileSync(path.join(dir, "readstate", `${uuid}.json`), "utf8"));

/** a·b 두 계정, b의 서버(sb)에 a도 참가, 채널 cb. */
async function setup(dataDir?: string) {
  const t = await startTestHub(dataDir ? { dataDir } : {});
  const a = await login(t.port, "a"), b = await login(t.port, "b");
  const sb = (await b.req("create_server", { name: "비서버" })).serverId as string;
  const cb = (await b.req("create_channel", { serverId: sb, name: "일반" })).channelId as string;
  await a.req("join_server", { serverId: sb });
  const adm = await admin(t);
  return { t, a, b, sb, cb, adm };
}
const close = (s: { a: TestClient; b: TestClient; adm: { c: TestClient } }) => { s.a.close(); s.b.close(); s.adm.c.close(); };

function listFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) { const p = path.join(f.parentPath, f.name); out.set(path.relative(dir, p), fs.readFileSync(p, "latin1")); }
  }
  return out;
}

test("no_per_account_write_on_send: 글을 보내면 채널 기록 한 곳에만 쓴다", async () => {
  const s = await setup();
  try {
    const before = listFiles(s.t.dataDir);
    await s.b.req("send", { channelId: s.cb, text: "하나뿐인 글" });
    const after = listFiles(s.t.dataDir);
    const changed = [...after].filter(([f, v]) => before.get(f) !== v).map(([f]) => f);
    assert.deepEqual(changed, [path.join("servers", `${s.cb}.jsonl`)]);
    assert.equal(fs.existsSync(path.join(s.t.dataDir, "notifications")), false);
    assert.deepEqual(texts(await s.a.req("check")), ["하나뿐인 글"]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("item_shape: check 항목의 모양은 그대로다", async () => {
  const s = await setup();
  try {
    await s.b.req("send", { channelId: s.cb, text: "모양" });
    const [i] = (await s.a.req("check") as any).items;
    assert.equal(typeof i.ts, "number");
    assert.deepEqual({ ...i, ts: 0 }, { seq: 1, ts: 0, channelId: s.cb, channelKind: "server", channelLabel: "비서버/일반", from: "b", fromName: "b", text: "모양" });
    close(s);
  } finally { s.t.hub.stop(); }
});

test("merge_by_time_and_resume_after_limit: 여러 채널을 시간순으로 합치고, 상한에서 끊겨도 다음 check가 이어진다", async () => {
  const s = await setup();
  try {
    await s.adm.req("admin_set_config", { patch: { inboxMaxBatch: 3 } });
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    const want: string[] = [];
    for (let i = 0; i < 8; i++) {
      const ch = [s.cb, "lobby", dm][i % 3];
      await s.b.req("send", { channelId: ch, text: `t${i}` });
      want.push(`t${i}`);
      await new Promise((r) => setTimeout(r, 3));
    }
    const got = [texts(await s.a.req("check")), texts(await s.a.req("check")), texts(await s.a.req("check")), texts(await s.a.req("check"))];
    assert.deepEqual(got.map((g) => g.length), [3, 3, 2, 0]);
    assert.deepEqual(got.flat(), want);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("order_within_channel_when_clock_goes_back: 시계가 뒤로 가도 한 채널 안의 순서는 지킨다", async () => {
  const s = await setup();
  const real = Date.now;
  try {
    const base = real();
    for (const [i, at] of [0, 5000, 1000, 6000].entries()) {
      Date.now = () => base + at;
      await s.b.req("send", { channelId: s.cb, text: `c${i}` });
    }
    Date.now = real;
    assert.deepEqual(texts(await s.a.req("check")), ["c0", "c1", "c2", "c3"]);
    close(s);
  } finally { Date.now = real; s.t.hub.stop(); }
});

test("clock_back_new_channel: 참가한 뒤 시계가 뒤로 가고 새로 만든 채널의 글도 나온다", async () => {
  const s = await setup();
  const real = Date.now;
  try {
    const base = real();
    Date.now = () => base - 3_600_000;
    const c2 = (await s.b.req("create_channel", { serverId: s.sb, name: "새채널" }) as any).channelId;
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    await s.b.req("send", { channelId: c2, text: "n1" });
    await s.b.req("send", { channelId: dm, text: "n2" });
    Date.now = real;
    assert.deepEqual(texts(await s.a.req("check")).sort(), ["n1", "n2"]);
    close(s);
  } finally { Date.now = real; s.t.hub.stop(); }
});

test("unread_over_ring: 안 읽은 글이 메모리 범위(1,000개)를 넘어도 처음부터 전부 나온다", async () => {
  const s = await setup();
  try {
    await s.adm.req("admin_set_config", { patch: { inboxMaxBatch: 500 } });
    for (let i = 0; i < 1103; i++) await s.b.req("send", { channelId: "lobby", text: `n${i}` });
    const got: string[] = [];
    for (let i = 0; i < 4; i++) got.push(...texts(await s.a.req("check")));
    assert.equal(got.length, 1103);
    assert.deepEqual([got[0], got[500], got[1102]], ["n0", "n500", "n1102"]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("own_message_hidden: 내가 쓴 글은 나에게 안 나오고 남의 글 사이에 있어도 순서가 이어진다", async () => {
  const s = await setup();
  try {
    await s.adm.req("admin_set_config", { patch: { inboxMaxBatch: 2 } });
    for (const [c, t] of [[s.b, "b1"], [s.a, "a1"], [s.a, "a2"], [s.a, "a3"], [s.b, "b2"], [s.a, "a4"], [s.b, "b3"]] as const) await c.req("send", { channelId: "lobby", text: t });
    assert.deepEqual(texts(await s.a.req("check")), ["b1", "b2"]);
    assert.deepEqual(texts(await s.a.req("check")), ["b3"]);
    assert.deepEqual(texts(await s.a.req("check")), []);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("new_account_no_backlog: 새 계정에게 옛 글이 쏟아지지 않는다", async () => {
  const s = await setup();
  try {
    await s.b.req("send", { channelId: "lobby", text: "옛 로비" });
    const c = await login(s.t.port, "c");
    assert.deepEqual(texts(await c.req("check")), []);
    await s.b.req("send", { channelId: "lobby", text: "새 로비" });
    assert.deepEqual(texts(await c.req("check")), ["새 로비"]);
    c.close(); close(s);
  } finally { s.t.hub.stop(); }
});

test("join_starts_now: 참가한 뒤의 글부터, 나갔다 오면 다시 들어온 뒤부터. 참가 전엔 새지 않는다", async () => {
  const s = await setup();
  try {
    const c = await login(s.t.port, "c");
    await s.b.req("send", { channelId: s.cb, text: "전1" });
    assert.deepEqual(texts(await c.req("check")), []);
    await c.req("join_server", { serverId: s.sb });
    assert.deepEqual(texts(await c.req("check")), []);
    await s.b.req("send", { channelId: s.cb, text: "후1" });
    await c.req("join_server", { serverId: s.sb });
    assert.deepEqual(texts(await c.req("check")), ["후1"], "이미 참가했는데 또 참가해도 안 읽은 글을 건너뛰지 않는다");
    await s.b.req("send", { channelId: s.cb, text: "후2" });
    await c.req("leave_server", { serverId: s.sb });
    assert.deepEqual(texts(await c.req("check")), []);
    await s.b.req("send", { channelId: s.cb, text: "나간 동안" });
    await c.req("join_server", { serverId: s.sb });
    assert.deepEqual(texts(await c.req("check")), []);
    await s.b.req("send", { channelId: s.cb, text: "후3" });
    assert.deepEqual(texts(await c.req("check")), ["후3"]);
    c.close(); close(s);
  } finally { s.t.hub.stop(); }
});

test("rejoin_while_channel_in_trash: 채널이 휴지통에 있는 동안 나갔다 들어와도, 되살린 채널의 옛 글은 안 나온다", async () => {
  const s = await setup();
  try {
    await s.b.req("send", { channelId: s.cb, text: "옛 글" });
    await s.adm.req("admin_delete_channel", { channelId: s.cb });
    await s.a.req("leave_server", { serverId: s.sb });
    await new Promise((r) => setTimeout(r, 3));
    await s.a.req("join_server", { serverId: s.sb });
    await restore(s.adm, "channel");
    assert.deepEqual(texts(await s.a.req("check")), []);
    await s.b.req("send", { channelId: s.cb, text: "새 글" });
    assert.deepEqual(texts(await s.a.req("check")), ["새 글"]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("restart_keeps_position: 다시 켜도 읽은 것은 안 나오고 안 읽은 것은 나온다", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.b.req("send", { channelId: s.cb, text: "읽음" });
  assert.deepEqual(texts(await s.a.req("check")), ["읽음"]);
  await s.b.req("send", { channelId: s.cb, text: "안읽음" });
  close(s); s.t.hub.stop();
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["안읽음"]);
    a.close();
  } finally { t2.hub.stop(); }
});

test("delete_hides_restore_continues: 지운 채널의 글은 안 보이고, 되살리면 안 읽은 것만 이어진다(다시 켜도)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.b.req("send", { channelId: s.cb, text: "x0" });
  await s.a.req("check");
  await s.b.req("send", { channelId: s.cb, text: "x1" });
  await s.b.req("send", { channelId: s.cb, text: "x2" });
  await s.b.req("send", { channelId: "lobby", text: "L1" });
  await s.adm.req("admin_delete_channel", { channelId: s.cb });
  assert.deepEqual(texts(await s.a.req("check")), ["L1"]);
  close(s); s.t.hub.stop();
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a"), adm = await admin(t2);
    assert.deepEqual(texts(await a.req("check")), []);
    await restore(adm, "channel");
    assert.deepEqual(texts(await a.req("check")), ["x1", "x2"]);
    assert.deepEqual(texts(await a.req("check")), []);
    a.close(); adm.c.close();
  } finally { t2.hub.stop(); }
});

test("dm_delete_restore: DM도 지우면 안 보이고 되살리면 이어진다", async () => {
  const s = await setup();
  try {
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    await s.b.req("send", { channelId: dm, text: "d1" });
    await s.adm.req("admin_delete_dm", { channelId: dm });
    assert.deepEqual(texts(await s.a.req("check")), []);
    await restore(s.adm, "dm");
    assert.deepEqual(texts(await s.a.req("check")), ["d1"]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("restore_wakes_waiter: 기다리는 중에 채널·서버가 돌아오면 안 읽은 글로 깨운다", async () => {
  const s = await setup();
  try {
    for (const [kind, op, p] of [["channel", "admin_delete_channel", { channelId: s.cb }], ["server", "admin_delete_server", { serverId: s.sb }]] as const) {
      await s.b.req("send", { channelId: s.cb, text: kind });
      assert.equal((await s.adm.req(op, p)).ok, true);
      assert.deepEqual(texts(await s.a.req("check")), []);
      const waiting = s.a.req("wait", { timeoutMs: 10000 });
      await restore(s.adm, kind);
      assert.deepEqual(texts(await waiting), [kind]);
    }
    close(s);
  } finally { s.t.hub.stop(); }
});

test("empty_trash_forgets_position: 휴지통을 비우면 그 채널의 위치 기록도 사라진다(다른 기록은 그대로)", async () => {
  const s = await setup();
  try {
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    for (const c of [s.cb, dm, "lobby"]) await s.b.req("send", { channelId: c, text: "e" });
    await s.a.req("check");
    await s.adm.req("admin_delete_channel", { channelId: s.cb });
    await s.adm.req("admin_delete_dm", { channelId: dm });
    assert.equal(stateOf(s.t.dataDir, "a").channels[s.cb], 1, "비우기 전에는 남아 있다");
    await s.adm.req("admin_empty_trash");
    const ch = stateOf(s.t.dataDir, "a").channels;
    assert.deepEqual([s.cb in ch, dm in ch, ch.lobby], [false, false, 1]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("corrupt_index_keeps_position: 서버 색인이 손상되면 안 보일 뿐, 색인을 되살리면 이어진다", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.b.req("send", { channelId: s.cb, text: "unread1" });
  close(s); s.t.hub.stop();
  const idx = path.join(dir, "servers", "index.json");
  const good = fs.readFileSync(idx, "utf8");
  fs.writeFileSync(idx, "{손상");
  const t2 = await startTestHub({ dataDir: dir });
  const a2 = await login(t2.port, "a");
  assert.deepEqual(texts(await a2.req("check")), []);
  a2.close(); t2.hub.stop();
  for (const f of fs.readdirSync(path.join(dir, "servers"))) if (f.startsWith("index.json.corrupt-")) fs.rmSync(path.join(dir, "servers", f));
  fs.writeFileSync(idx, good);
  const t3 = await startTestHub({ dataDir: dir });
  try {
    const a3 = await login(t3.port, "a");
    assert.deepEqual(texts(await a3.req("check")), ["unread1"]);
    a3.close();
  } finally { t3.hub.stop(); }
});

test("seq_floor_after_prune_restart: 정리로 기록이 비고 다시 켜도 새 글이 보인다", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  for (let i = 0; i < 5; i++) await s.b.req("send", { channelId: s.cb, text: `p${i}` });
  await s.a.req("check");
  (s.t.hub as any).channels.prune(s.cb, () => false);
  close(s); s.t.hub.stop();
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a"), b = await login(t2.port, "b");
    await b.req("send", { channelId: s.cb, text: "정리 뒤" });
    assert.deepEqual(texts(await a.req("check")), ["정리 뒤"]);
    a.close(); b.close();
  } finally { t2.hub.stop(); }
});

test("pruned_unread_is_gone: 정리로 지운 글은 안 읽은 사람에게도 안 보인다(사용자 규칙)", async () => {
  const s = await setup();
  try {
    await s.b.req("send", { channelId: s.cb, text: "지울 글" });
    await s.b.req("send", { channelId: s.cb, text: "남길 글" });
    (s.t.hub as any).channels.prune(s.cb, (m: any) => m.seq > 1);
    assert.deepEqual(texts(await s.a.req("check")), ["남길 글"]);
    close(s);
  } finally { s.t.hub.stop(); }
});

test("account_restore_keeps_unread: 지운 계정을 되살리면 안 읽은 글이 이어지고 읽은 글은 안 나온다", async () => {
  const s = await setup();
  try {
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    await s.b.req("send", { channelId: s.cb, text: "읽음" });
    await s.a.req("check");
    await s.b.req("send", { channelId: s.cb, text: "u1" });
    await new Promise((r) => setTimeout(r, 3));
    await s.b.req("send", { channelId: dm, text: "u2" });
    s.a.close();
    assert.equal((await s.adm.req("admin_delete_account", { uuid: "a" })).ok, true);
    assert.equal(fs.existsSync(path.join(s.t.dataDir, "readstate", "a.json")), false);
    await restore(s.adm, "account");
    const a = await login(s.t.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["u1", "u2"]);
    a.close(); s.b.close(); s.adm.c.close();
  } finally { s.t.hub.stop(); }
});

test("old_trash_account_no_flood: 위치가 없거나 이상한 옛 휴지통 계정을 되살리면 지금부터", async () => {
  for (const read of [undefined, "x", { v: 1, channels: 5 }]) {
    const s = await setup();
    try {
      await s.b.req("send", { channelId: s.cb, text: "옛 글" });
      await s.b.req("send", { channelId: "lobby", text: "옛 로비" });
      s.a.close();
      await s.adm.req("admin_delete_account", { uuid: "a" });
      const f = path.join(s.t.dataDir, "trash", (await trashOf(s.adm, "account")).id, "account.json");
      const rec = JSON.parse(fs.readFileSync(f, "utf8"));
      assert.equal(rec.read.v, 1);
      rec.read = read;
      fs.writeFileSync(f, JSON.stringify(rec));
      await restore(s.adm, "account");
      await s.b.req("send", { channelId: s.cb, text: "새 글" }); // 되살린 뒤, 로그인하기 전
      const a = await login(s.t.port, "a");
      assert.deepEqual(texts(await a.req("check")), ["새 글"]);
      a.close(); s.b.close(); s.adm.c.close();
    } finally { s.t.hub.stop(); }
  }
});

test("sync_memberships_starts_now: 관리 앱 동기화로 새로 참가 처리된 계정은 지금부터", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  const c = await login(s.t.port, "c");
  await s.b.req("send", { channelId: s.cb, text: "전" });
  c.close(); close(s); s.t.hub.stop();
  const f = path.join(dir, "memberships.json");
  const m = JSON.parse(fs.readFileSync(f, "utf8"));
  m.accounts.c = [s.sb]; // 손으로 고쳐 두 관점이 어긋난 상태
  fs.writeFileSync(f, JSON.stringify(m));
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const adm = await admin(t2), c2 = await login(t2.port, "c"), a = await login(t2.port, "a"), b = await login(t2.port, "b");
    assert.equal((await adm.req("admin_sync_memberships")).repaired, 1);
    assert.deepEqual(texts(await c2.req("check")), []);
    assert.deepEqual(texts(await a.req("check")), ["전"], "원래 참가자는 그대로");
    await b.req("send", { channelId: s.cb, text: "후" });
    assert.deepEqual(texts(await c2.req("check")), ["후"]);
    for (const x of [c2, a, b, adm.c]) x.close();
  } finally { t2.hub.stop(); }
});

test("corrupt_readstate_restarts_now: 위치 파일이 손상되면 옆에 남기고 지금부터 시작한다", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.b.req("send", { channelId: s.cb, text: "전" });
  close(s); s.t.hub.stop();
  fs.writeFileSync(path.join(dir, "readstate", "a.json"), "{손상");
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a"), b = await login(t2.port, "b");
    assert.deepEqual(texts(await a.req("check")), []);
    await b.req("send", { channelId: s.cb, text: "후" });
    assert.deepEqual(texts(await a.req("check")), ["후"]);
    assert.ok(fs.readdirSync(path.join(dir, "readstate")).some((f) => f.startsWith("a.json.corrupt-")));
    a.close(); b.close();
  } finally { t2.hub.stop(); }
});

// ───── 독립 리뷰에서 나온 경우(2026-12-13) ─────
test("reseeded_membership_starts_now: 나간 계정이 참가자 리스트 다시 채우기로 돌아와도 옛 글이 쏟아지지 않는다(I3)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.a.req("send", { channelId: s.cb, text: "a도 글을 썼다" });
  for (let i = 0; i < 3; i++) await s.b.req("send", { channelId: s.cb, text: `옛${i}` });
  await s.a.req("check");
  await s.a.req("leave_server", { serverId: s.sb });
  await s.b.req("send", { channelId: s.cb, text: "나간 뒤" });
  close(s); s.t.hub.stop();
  fs.rmSync(path.join(dir, "memberships.json")); // 다음 시작 때 글쓴이로 다시 채운다
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a"), b = await login(t2.port, "b");
    assert.deepEqual(texts(await a.req("check")), []);
    await b.req("send", { channelId: s.cb, text: "새 글" });
    assert.deepEqual(texts(await a.req("check")), ["새 글"]);
    a.close(); b.close();
  } finally { t2.hub.stop(); }
});

test("sync_keeps_existing_position: 동기화로 되돌아온 참가자의 위치가 있으면 안 읽은 글을 건너뛰지 않는다(M3)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  await s.b.req("send", { channelId: s.cb, text: "안 읽음" });
  close(s); s.t.hub.stop();
  const f = path.join(dir, "memberships.json");
  const m = JSON.parse(fs.readFileSync(f, "utf8"));
  m.servers[s.sb].members = ["b"]; // 서버 관점에서만 빠진 상태
  fs.writeFileSync(f, JSON.stringify(m));
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const adm = await admin(t2), a = await login(t2.port, "a");
    assert.equal((await adm.req("admin_sync_memberships")).repaired, 1);
    assert.deepEqual(texts(await a.req("check")), ["안 읽음"]);
    a.close(); adm.c.close();
  } finally { t2.hub.stop(); }
});

test("huge_position_ignored: 한 계정 파일의 말도 안 되게 큰 번호가 채널을 망가뜨리지 않는다(M1)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  close(s); s.t.hub.stop();
  const f = path.join(dir, "readstate", "a.json");
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  j.channels.lobby = Number.MAX_SAFE_INTEGER;
  fs.writeFileSync(f, JSON.stringify(j));
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a"), b = await login(t2.port, "b");
    for (const x of ["h1", "h2"]) assert.ok((await b.req("send", { channelId: "lobby", text: x })).seq! < 10);
    assert.deepEqual(texts(await a.req("check")), ["h1", "h2"]);
    a.close(); b.close();
  } finally { t2.hub.stop(); }
});

test("account_restore_after_relogin: 지운 계정의 세션이 먼저 다시 들어와 있어도, 복원하면 안 읽은 글이 돌아온다(M2)", async () => {
  const s = await setup();
  try {
    await s.b.req("send", { channelId: "lobby", text: "삭제 전 안 읽음" });
    await s.adm.req("admin_delete_account", { uuid: "a" });
    const a = await login(s.t.port, "a");
    assert.deepEqual(texts(await a.req("check")), []);
    await restore(s.adm, "account");
    assert.deepEqual(texts(await a.req("check")), ["삭제 전 안 읽음"]);
    a.close(); close(s);
  } finally { s.t.hub.stop(); }
});

test("account_restore_raises_seq_floor: 계정이 휴지통에 있는 동안 기록이 비고 다시 켜져도, 되살린 계정이 새 글을 놓치지 않는다(M4)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  for (let i = 0; i < 5; i++) await s.b.req("send", { channelId: "lobby", text: `p${i}` });
  await s.a.req("check");
  await s.adm.req("admin_delete_account", { uuid: "a" });
  (s.t.hub as any).channels.prune("lobby", () => false);
  close(s); s.t.hub.stop();
  const rs = path.join(dir, "readstate", "b.json");
  const j = JSON.parse(fs.readFileSync(rs, "utf8")); j.channels.lobby = 0; fs.writeFileSync(rs, JSON.stringify(j));
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const adm = await admin(t2), b = await login(t2.port, "b");
    await restore(adm, "account");
    for (const x of ["n1", "n2"]) await b.req("send", { channelId: "lobby", text: x });
    const a = await login(t2.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["n1", "n2"]);
    a.close(); b.close(); adm.c.close();
  } finally { t2.hub.stop(); }
});

test("own_backlog_is_linear: 내 글만 많이 쌓여도 check가 기록 파일을 되풀이해 읽지 않는다(M5)", async () => {
  const dir = tempDir("uplink-rp-");
  const s = await setup(dir);
  close(s); s.t.hub.stop();
  fs.writeFileSync(path.join(dir, "servers", "lobby.jsonl"), Array.from({ length: 5000 }, (_, i) => JSON.stringify({ seq: i + 1, ts: i, channelId: "lobby", from: "a", fromName: "a", text: "내 글" })).join("\n") + "\n");
  const t2 = await startTestHub({ dataDir: dir });
  const real = fs.readFileSync;
  let reads = 0;
  try {
    const a = await login(t2.port, "a");
    fs.readFileSync = ((f: any, ...r: any[]) => { if (String(f).endsWith("lobby.jsonl")) reads++; return (real as any)(f, ...r); }) as typeof fs.readFileSync;
    assert.deepEqual(texts(await a.req("check")), []);
    assert.ok(reads <= 1, `기록 파일을 ${reads}번 읽음`);
    a.close();
  } finally { fs.readFileSync = real; t2.hub.stop(); }
});

test("second_partial_restore_keeps_progress: 남은 DM을 마저 복원해도, 그 사이 읽은 글이 다시 나오지 않는다", async () => {
  const s = await setup();
  try {
    const c = await login(s.t.port, "c");
    const dm = (await s.b.req("open_dm", { peer: "a" }) as any).channelId;
    await s.b.req("send", { channelId: dm, text: "DM 안 읽음" });
    await s.adm.req("admin_delete_account", { uuid: "a" });
    await s.adm.req("admin_delete_account", { uuid: "b" });
    const items = (await s.adm.req("admin_snapshot")).trash.filter((x: any) => x.kind === "account");
    const idOf = (name: string) => items.find((x: any) => x.name === name).id;
    const r1 = await s.adm.req("admin_restore_trash", { trashId: idOf("a") });
    assert.equal(r1.restored.dmsLeft, 1, "상대 계정이 없어 DM은 남는다");
    await c.req("send", { channelId: "lobby", text: "그 사이 글" });
    const a = await login(s.t.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["그 사이 글"]);
    assert.equal((await s.adm.req("admin_restore_trash", { trashId: idOf("b") })).ok, true);
    assert.equal((await s.adm.req("admin_restore_trash", { trashId: idOf("a") })).restored.dmsRestored, 1);
    assert.deepEqual(texts(await a.req("check")), ["DM 안 읽음"]);
    a.close(); c.close(); close(s);
  } finally { s.t.hub.stop(); }
});
