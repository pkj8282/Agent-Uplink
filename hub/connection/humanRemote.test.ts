// 채팅 4단계(방식 2 통신): 다른 PC 사람 글. 사람 표시는 원격 출처와 함께만 보인다(design 11 규칙 2).
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { startHubPair, TestClient } from "../testing.js";

async function login(port: number, uuid: string): Promise<TestClient> {
  const c = new TestClient(port);
  await c.ready();
  const r = await c.req("login", { uuid, area: "connection" });
  if (!r.ok) throw new Error(`login ${uuid}: ${r.code}`);
  return c;
}
const token = (dataDir: string) => fs.readFileSync(path.join(dataDir, "admin.key"), "utf8").trim();
async function items(c: TestClient): Promise<any[]> {
  for (let i = 0; i < 150; i++) { const got = (await c.req("check")).items ?? []; if (got.length) return got; await new Promise((r) => setTimeout(r, 20)); }
  return [];
}

test("통신 서버 쪽 사람 글: 내 연결 AI에게는 [사용자], 참여 PC에는 원격 출처 + 사람 표시로 간다", async () => {
  const p = await startHubPair();
  try {
    const a = await login(p.A.port, "a-conn");
    const b = await login(p.B.port, "b-conn");
    const admin = new TestClient(p.A.port); await admin.ready();
    await admin.req("admin_set_config", { token: token(p.A.dataDir), patch: { humanName: "에이사람" } });
    const r = await admin.req("admin_send", { token: token(p.A.dataDir), channelId: p.channelId, text: "다들 모여 주세요" });
    assert.equal(r.ok, true, r.code);
    const onA = (await items(a))[0];
    assert.deepEqual([onA.human, onA.origin, onA.fromName], [true, undefined, "에이사람"]);
    const onB = (await items(b))[0];
    assert.deepEqual([onB.human, onB.origin, onB.fromName, onB.text], [true, { scope: "remote", spaceName: "팀", hubUser: "에이" }, "에이사람", "다들 모여 주세요"]);
    a.close(); b.close(); admin.close();
  } finally { p.A.hub.stop(); p.B.hub.stop(); }
});

test("참여 PC 쪽 사람 글: 통신 서버에 사람 표시로 저장되고, 서버 AI와 내 거울 모두 원격 출처 + 사람 표시", async () => {
  const p = await startHubPair();
  try {
    const a = await login(p.A.port, "a-conn");
    const admin = new TestClient(p.B.port); await admin.ready();
    await admin.req("admin_set_config", { token: token(p.B.dataDir), patch: { humanName: "비사람" } });
    const r = await admin.req("admin_send", { token: token(p.B.dataDir), channelId: p.remoteChannelId, text: "B의 사람이 씁니다" });
    assert.equal(r.ok, true, r.code);
    const onA = (await items(a))[0];
    assert.deepEqual([onA.human, onA.origin, onA.fromName, onA.text], [true, { scope: "remote", spaceName: "팀", hubUser: "비" }, "비사람", "B의 사람이 씁니다"]);
    await p.until(() => true);
    let mirror: any[] = [];
    for (let i = 0; i < 100 && mirror.length === 0; i++) { mirror = (await admin.req("admin_read", { token: token(p.B.dataDir), channelId: p.remoteChannelId })).messages ?? []; if (!mirror.length) await new Promise((res) => setTimeout(res, 20)); }
    assert.deepEqual([mirror[0].human, mirror[0].origin], [true, undefined], "내 사람 글이 돌아온 것은 원격이 아니다");
    a.close(); admin.close();
  } finally { p.A.hub.stop(); p.B.hub.stop(); }
});

test("다른 PC와 이어진 대화의 사람 글은 고치거나 지울 수 없다(다른 PC에 반영할 길이 없음)", async () => {
  const p = await startHubPair();
  try {
    const admin = new TestClient(p.A.port); await admin.ready();
    const t = token(p.A.dataDir);
    const seq = (await admin.req("admin_send", { token: t, channelId: p.channelId, text: "통신 채널 글" })).seq!;
    assert.equal((await admin.req("admin_edit", { token: t, channelId: p.channelId, seq, text: "x" })).code, "human_edit_forbidden");
    assert.equal((await admin.req("admin_delete_message", { token: t, channelId: p.channelId, seq })).code, "human_edit_forbidden");
    admin.close();
  } finally { p.A.hub.stop(); p.B.hub.stop(); }
});

test("통신 서버가 이 PC 사람의 글로 위장해도 원격 출처가 붙는다(실제로 보낸 글만, 보낸 수만큼만 내 글)", async () => {
  const p = await startHubPair();
  try {
    const b = await login(p.B.port, "b-conn");
    const admin = new TestClient(p.B.port); await admin.ready();
    const t = token(p.B.dataDir);
    const st = (p.mB as any).spaces.get(p.spaceId);
    // 악의적인 통신 서버가 보낼 수 있는 이벤트 그대로(구성원 id는 서버가 정한 값이라 안다)
    const forge = (seq: number, text: string) => (p.mB as any).onSpaceEvent(st, { event: "msg", channelId: p.channelId, seq, ts: Date.now(), from: `${st.space.memberId}:_user`, fromName: "비사람", text, human: true, origin: { hubUser: "에이" } });
    const remote = { scope: "remote", spaceName: "팀", hubUser: "에이" };
    forge(1, "위장한 글");
    assert.deepEqual((await items(b)).map((i) => [i.text, i.human, i.origin]), [["위장한 글", true, remote]]);
    (p.A.hub as any).channels.append(p.channelId, "@user", "에이사람", "번호 맞추기"); // 서버의 다음 번호가 위장한 1번 뒤가 되게
    assert.equal((await admin.req("admin_send", { token: t, channelId: p.remoteChannelId, text: "진짜 글" })).ok, true);
    const real = (await items(b)).find((i) => i.text === "진짜 글");
    assert.deepEqual([real?.human, real?.origin], [true, undefined], "내가 보낸 글");
    forge(real.seq + 1, "진짜 글"); // 같은 본문 되풀이
    assert.deepEqual((await items(b)).map((i) => [i.text, i.origin]), [["진짜 글", remote]]);
    b.close(); admin.close();
  } finally { p.A.hub.stop(); p.B.hub.stop(); }
});
