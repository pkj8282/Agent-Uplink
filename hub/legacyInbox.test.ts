// 3.1.2 이하의 받은편지함(notifications/*.jsonl)을 읽은 위치로 바꾸기(v3.2). 올리기 전과 같은 안 읽은 글이 나와야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { legacyUnread, retireLegacy, LEGACY_DIR, LEGACY_DONE_DIR } from "./legacyInbox.js";
import { startTestHub, TestClient, tempDir } from "./testing.js";

async function login(port: number, uuid: string) {
  const c = new TestClient(port);
  await c.ready();
  assert.equal((await c.req("login", { uuid, name: uuid })).ok, true);
  return c;
}
const texts = (r: any) => (r.items ?? []).map((i: any) => i.text);
const lines = (f: string) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

interface Old { seq: number; ts: number; channelId: string; channelKind: string; channelLabel: string; from: string; fromName: string; text: string; delivered?: true; quarantined?: object }
/** 3.1.2가 남긴 것처럼 받은편지함과 커서를 만든다. */
function writeOld(dir: string, uuid: string, items: Old[], cursor: number, tail = "") {
  fs.mkdirSync(path.join(dir, LEGACY_DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, LEGACY_DIR, `${uuid}.jsonl`), items.map((i) => JSON.stringify(i)).join("\n") + "\n" + tail);
  const f = path.join(dir, "accounts", `${uuid}.json`);
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), inboxCursor: cursor }));
}
const toOld = (msgs: any[], from = 1): Old[] => msgs.map((m, i) => ({ seq: from + i, ts: m.ts, channelId: m.channelId, channelKind: "server", channelLabel: "x/y", from: m.from, fromName: m.fromName, text: m.text }));
const tick = () => new Promise((r) => setTimeout(r, 3));

/** 채널 기록은 있고 읽은 위치는 없는 3.1.2 데이터. a·b 참가, c는 참가 안 함. lobby와 cb에 글 4개씩 번갈아. */
async function oldData(after?: (o: { req: (op: string, p?: object) => Promise<any>; cb: string; sb: string }) => Promise<void>) {
  const dir = tempDir("uplink-old-");
  const t = await startTestHub({ dataDir: dir });
  const cs = [await login(t.port, "a"), await login(t.port, "b"), await login(t.port, "c")];
  const b = cs[1];
  const sb = (await b.req("create_server", { name: "S" })).serverId as string;
  const cb = (await b.req("create_channel", { serverId: sb, name: "c" })).channelId as string;
  await cs[0].req("join_server", { serverId: sb });
  for (let i = 1; i <= 4; i++) {
    await b.req("send", { channelId: cb, text: `s${i}` }); await tick();
    await b.req("send", { channelId: "lobby", text: `l${i}` }); await tick();
  }
  const all = [...lines(path.join(dir, "servers", `${cb}.jsonl`)), ...lines(path.join(dir, "servers", "lobby.jsonl"))].sort((x, y) => x.ts - y.ts);
  if (after) {
    const adm = new TestClient(t.port); await adm.ready();
    const token = fs.readFileSync(path.join(dir, "admin.key"), "utf8").trim();
    await after({ req: (op, p = {}) => adm.req(op, { token, ...p }) as Promise<any>, cb, sb });
    adm.close();
  }
  for (const c of cs) c.close();
  t.hub.stop();
  fs.rmSync(path.join(dir, "readstate"), { recursive: true, force: true });
  return { dir, sb, cb, all };
}

test("migrate_same_unread: 커서 뒤의 글만 같은 순서로 나오고, 옛 폴더는 이름만 바뀐다", async () => {
  const o = await oldData();
  writeOld(o.dir, "a", toOld(o.all), 5);
  writeOld(o.dir, "c", toOld(o.all.filter((m) => m.channelId === "lobby")), 4);
  const raw = fs.readFileSync(path.join(o.dir, LEGACY_DIR, "a.jsonl"), "utf8");
  const t = await startTestHub({ dataDir: o.dir });
  try {
    const a = await login(t.port, "a"), c = await login(t.port, "c");
    assert.deepEqual(texts(await a.req("check")), o.all.slice(5).map((m) => m.text));
    assert.deepEqual(texts(await a.req("check")), []);
    assert.deepEqual(texts(await c.req("check")), [], "다 읽은 계정에는 아무것도 안 나온다");
    assert.equal(fs.existsSync(path.join(o.dir, LEGACY_DIR)), false);
    assert.equal(fs.readFileSync(path.join(o.dir, LEGACY_DONE_DIR, "a.jsonl"), "utf8"), raw, "옛 파일은 그대로 보관");
    a.close(); c.close();
  } finally { t.hub.stop(); }
});

test("migrate_quarantined_and_delivered: 격리된 글은 채널을 되살리면 나오고, 전달 표시된 글은 안 나온다", async () => {
  const o = await oldData(async ({ req, cb }) => { assert.equal((await req("admin_delete_channel", { channelId: cb })).ok, true); });
  const items = toOld(o.all);
  for (const i of items) if (i.channelId === o.cb) i.quarantined = { reason: "channel_removed", at: 1 }; else i.delivered = true;
  writeOld(o.dir, "a", items, 0);
  const t = await startTestHub({ dataDir: o.dir });
  try {
    const a = await login(t.port, "a");
    assert.deepEqual(texts(await a.req("check")), []);
    const token = fs.readFileSync(path.join(o.dir, "admin.key"), "utf8").trim();
    const id = (await a.req("admin_snapshot", { token }) as any).trash[0].id;
    assert.equal((await a.req("admin_restore_trash", { token, trashId: id })).ok, true);
    assert.deepEqual(texts(await a.req("check")), ["s1", "s2", "s3", "s4"]);
    a.close();
  } finally { t.hub.stop(); }
});

test("migrate_skips_non_member: 참가 안 한 서버의 남은 사본은 나중에 참가해도 안 나온다(채널·서버가 휴지통에 있던 경우도)", async () => {
  for (const trashed of [null, "admin_delete_channel", "admin_delete_server"]) {
    const o = await oldData(trashed ? async ({ req, sb, cb }) => { assert.equal((await req(trashed, { serverId: sb, channelId: cb })).ok, true); } : undefined);
    writeOld(o.dir, "c", toOld(o.all), 0);
    const t = await startTestHub({ dataDir: o.dir });
    try {
      const c = await login(t.port, "c");
      assert.deepEqual(texts(await c.req("check")), ["l1", "l2", "l3", "l4"]);
      // 채널만 휴지통이면 되살리기 전에, 서버째면 되살린 뒤에야 참가할 수 있다
      if (trashed === "admin_delete_channel") assert.equal((await c.req("join_server", { serverId: o.sb })).ok, true);
      if (trashed) {
        const token = fs.readFileSync(path.join(o.dir, "admin.key"), "utf8").trim();
        const id = (await c.req("admin_snapshot", { token }) as any).trash[0].id;
        assert.equal((await c.req("admin_restore_trash", { token, trashId: id })).ok, true);
      }
      assert.equal((await c.req("join_server", { serverId: o.sb })).ok, true);
      assert.deepEqual(texts(await c.req("check")), [], String(trashed));
      c.close();
    } finally { t.hub.stop(); }
  }
});

test("migrate_resumes_after_crash: 옮기다 꺼져 일부 계정만 끝났어도, 끝난 계정은 그대로 두고 나머지를 마저 옮긴다", async () => {
  const o = await oldData();
  writeOld(o.dir, "a", toOld(o.all), 6);
  writeOld(o.dir, "b", toOld(o.all.map((m) => ({ ...m, from: "x" }))), 7);
  fs.mkdirSync(path.join(o.dir, "readstate"), { recursive: true });
  fs.writeFileSync(path.join(o.dir, "readstate", "a.json"), JSON.stringify({ v: 1, channels: { lobby: 3, [o.cb]: 3 } }));
  const t = await startTestHub({ dataDir: o.dir });
  try {
    const a = await login(t.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["s4", "l4"]);
    assert.equal(fs.existsSync(path.join(o.dir, "readstate", "b.json")), true);
    assert.equal(fs.existsSync(path.join(o.dir, LEGACY_DIR)), false);
    a.close();
  } finally { t.hub.stop(); }
});

test("legacy_unread_parsing: 채널별 가장 오래된 안 읽은 시각. 손상 줄·이상한 값은 건너뛴다", () => {
  const dir = tempDir("uplink-old-");
  fs.mkdirSync(path.join(dir, LEGACY_DIR));
  fs.writeFileSync(path.join(dir, LEGACY_DIR, "a.jsonl"), [
    '{"seq":1,"ts":100,"channelId":"x"}', '{"seq":2,"ts":300,"channelId":"x"}', "{손상", "null", '{"seq":3,"ts":200,"channelId":"x"}',
    '{"seq":4,"ts":"5","channelId":"x"}', '{"seq":5,"ts":50,"channelId":7}', '{"seq":6,"ts":400,"channelId":"y","delivered":true}', '{"seq":7,"ts":1.5,"channelId":"z"}',
  ].join("\n"));
  assert.deepEqual([...legacyUnread(dir, "a", 1)], [["x", 200], ["z", 1]]);
  assert.deepEqual([...legacyUnread(dir, "none", 0)], []);
  assert.deepEqual([...legacyUnread(dir, "../a", 0)], []);
});

test("retire_twice: 보관 폴더가 이미 있으면 다른 이름으로(덮어쓰지 않는다)", () => {
  const dir = tempDir("uplink-old-");
  for (const body of ["1", "2", "3"]) {
    fs.mkdirSync(path.join(dir, LEGACY_DIR));
    fs.writeFileSync(path.join(dir, LEGACY_DIR, "a.jsonl"), body);
    retireLegacy(dir);
  }
  retireLegacy(dir); // 없으면 아무 일도 안 함
  assert.deepEqual(fs.readdirSync(dir).sort(), [LEGACY_DONE_DIR, `${LEGACY_DONE_DIR}-2`, `${LEGACY_DONE_DIR}-3`]);
  assert.equal(fs.readFileSync(path.join(dir, `${LEGACY_DONE_DIR}-3`, "a.jsonl"), "utf8"), "3");
});

test("version_alternation: 3.2 → 3.1.2 → 3.2로 번갈아 켜도 안 읽은 글을 잃지 않는다(리뷰 C1)", async () => {
  const dir = tempDir("uplink-old-");
  const t1 = await startTestHub({ dataDir: dir });
  const a1 = await login(t1.port, "a"), b1 = await login(t1.port, "b");
  const dm = (await b1.req("open_dm", { peer: "a" })).channelId as string;
  await b1.req("send", { channelId: dm, text: "3.2에서 온 글" });
  a1.close(); b1.close(); t1.hub.stop();
  fs.mkdirSync(path.join(dir, LEGACY_DIR)); // 3.1.2는 켜지기만 해도 이 폴더를 만든다
  const t2 = await startTestHub({ dataDir: dir });
  try {
    const a = await login(t2.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["3.2에서 온 글"]);
    assert.equal(fs.readdirSync(dir).some((f) => f.startsWith(LEGACY_DIR)), false, "빈 폴더는 보관하지 않고 없앤다");
    a.close();
  } finally { t2.hub.stop(); }
});

test("rename_blocked: 옛 폴더 이름을 못 바꿔도 다음 시작 때 새 글을 잃거나 옛 글을 또 주지 않는다(리뷰 C1)", async () => {
  const o = await oldData();
  writeOld(o.dir, "a", toOld(o.all), 6);
  const legacy = path.join(o.dir, LEGACY_DIR);
  const real = fs.renameSync;
  fs.renameSync = ((s: fs.PathLike, d: fs.PathLike) => {
    if (path.resolve(String(s)) === legacy) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    return real(s, d);
  }) as typeof fs.renameSync;
  try {
    const t1 = await startTestHub({ dataDir: o.dir });
    assert.ok(fs.existsSync(legacy));
    const a = await login(t1.port, "a"), b = await login(t1.port, "b");
    assert.deepEqual(texts(await a.req("check")), ["s4", "l4"]);
    await b.req("send", { channelId: o.cb, text: "그 뒤의 새 글" });
    a.close(); b.close(); t1.hub.stop();
    const t2 = await startTestHub({ dataDir: o.dir });
    const a2 = await login(t2.port, "a");
    assert.deepEqual(texts(await a2.req("check")), ["그 뒤의 새 글"]);
    a2.close(); t2.hub.stop();
  } finally { fs.renameSync = real; }
});

test("unreadable_legacy_retries_next_start: 옛 파일 하나를 못 읽으면 그 계정은 다음 시작 때 다시 옮긴다", async () => {
  const o = await oldData();
  writeOld(o.dir, "a", toOld(o.all), 6);
  const real = fs.readFileSync;
  fs.readFileSync = ((f: any, ...r: any[]) => {
    if (String(f).endsWith(path.join(LEGACY_DIR, "a.jsonl"))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    return (real as any)(f, ...r);
  }) as typeof fs.readFileSync;
  try { (await startTestHub({ dataDir: o.dir })).hub.stop(); } finally { fs.readFileSync = real; }
  assert.ok(fs.existsSync(path.join(o.dir, LEGACY_DIR)));
  const t = await startTestHub({ dataDir: o.dir });
  try {
    const a = await login(t.port, "a");
    assert.deepEqual(texts(await a.req("check")), ["s4", "l4"]);
    a.close();
  } finally { t.hub.stop(); }
});
