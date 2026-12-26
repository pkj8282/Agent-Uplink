// 채팅 4단계(방식 1 공간): 사람 글이 저장소를 거쳐 다른 PC에 원격 출처 + 사람 표시로 간다. 옛 버전은 정해진 칸만 담아 보통 글로 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient } from "./testing.js";
import { MemoryBackend } from "./connection/storage/backend.js";

async function hub(backend: MemoryBackend) {
  const t = await startTestHub({ space1BackendForTest: () => backend, connBackoffMs: [50, 100] } as any);
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const c = new TestClient(t.port);
  await c.ready();
  const req = (op: string, p: object = {}) => c.req(op, { token, ...p }) as Promise<any>;
  return { ...t, c, req };
}
async function login(port: number, uuid: string) {
  const c = new TestClient(port);
  await c.ready();
  assert.equal((await c.req("login", { uuid })).ok, true);
  return c;
}

async function setup() {
  const be = new MemoryBackend();
  const A = await hub(be), B = await hub(be);
  await A.req("admin_conn_set_user", { name: "에이" });
  await B.req("admin_conn_set_user", { name: "비" });
  await A.req("admin_set_config", { patch: { humanName: "에이사람" } });
  await B.req("admin_set_config", { patch: { humanName: "비사람" } });
  const aiA = await login(A.port, "a-ai");
  const srv = await aiA.req("create_server", { name: "팀" });
  const ch = (await aiA.req("create_channel", { serverId: srv.serverId, name: "작업방" })).channelId as string;
  const made = await A.req("admin_conn_s1_create", { spaceName: "공간", localServerId: srv.serverId, repo: "me/space", ghToken: "ghp_A", intervalSec: 30 });
  const inv = await A.req("admin_conn_s1_invite", { spaceId: made.spaceId, label: "비", expiresInMs: 60_000 });
  assert.equal((await B.req("admin_conn_s1_join", { code: inv.code, ghToken: "ghp_B" })).ok, true);
  await A.req("admin_conn_s1_sync_now", { spaceId: made.spaceId });
  await B.req("admin_conn_s1_sync_now", { spaceId: made.spaceId });
  const aiB = await login(B.port, "b-ai");
  await aiB.req("join_server", { serverId: `s1:${made.spaceId}` });
  const sync = async () => { await A.req("admin_conn_s1_sync_now", { spaceId: made.spaceId }); await B.req("admin_conn_s1_sync_now", { spaceId: made.spaceId }); await A.req("admin_conn_s1_sync_now", { spaceId: made.spaceId }); };
  const done = () => { aiA.close(); aiB.close(); A.hub.stop(); B.hub.stop(); };
  return { A, B, aiA, aiB, ch, mirror: `s1:${made.spaceId}:${ch}`, sync, done };
}

test("공간 관리자 쪽 사람 글: 구성원 PC에 원격 출처 + 사람 표시로 가고, 그 PC의 AI도 그렇게 받는다", async () => {
  const s = await setup();
  try {
    assert.equal((await s.A.req("admin_send", { channelId: s.ch, text: "공간에 쓰는 사람 글" })).ok, true);
    await s.aiB.req("check");
    await s.sync();
    const got = ((await s.aiB.req("check")).items ?? []) as any[];
    const m = got.find((i) => i.text === "공간에 쓰는 사람 글");
    assert.deepEqual([m?.human, m?.fromName, m?.origin?.hubUser], [true, "에이사람", "에이"]);
  } finally { s.done(); }
});

test("공간 구성원 쪽 사람 글: 거울 채널에 쓰고, 관리자 PC에 원격 출처 + 사람 표시로 간다. 거울의 사람 글은 고칠 수 없다", async () => {
  const s = await setup();
  try {
    const r = await s.B.req("admin_send", { channelId: s.mirror, text: "구성원 사람 글" });
    assert.equal(r.ok, true, r.code);
    await s.sync();
    const onA = ((await s.A.req("admin_read", { channelId: s.ch })).messages as any[]).find((m) => m.text === "구성원 사람 글");
    assert.deepEqual([onA?.human, onA?.fromName, onA?.origin?.hubUser], [true, "비사람", "비"]);
    assert.equal((await s.B.req("admin_edit", { channelId: s.mirror, seq: r.seq, text: "x" })).code, "human_edit_forbidden");
  } finally { s.done(); }
});

test("공간 관리자가 고친 글의 알림도 원격 출처와 함께 간다(구성원 쪽 원래 글은 그 PC 번호가 달라 그대로)", async () => {
  const s = await setup();
  try {
    const seq = (await s.A.req("admin_send", { channelId: s.ch, text: "10시 회의" })).seq;
    await s.sync();
    assert.equal((await s.A.req("admin_edit", { channelId: s.ch, seq, text: "11시 회의" })).ok, true);
    await s.sync();
    const onB = (await s.B.req("admin_read", { channelId: s.mirror })).messages as any[];
    const note = onB.find((m) => m.ref);
    assert.deepEqual([note?.human, note?.ref?.kind, note?.ref?.quote, note?.text, note?.origin?.hubUser], [true, "edit", "10시 회의", "11시 회의", "에이"]);
  } finally { s.done(); }
});
