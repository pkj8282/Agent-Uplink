// 채팅 4단계(방식 3 망): 사람 표시가 서명된 기록과 중계 쓰기로 퍼진다. 옛 서버는 모르는 칸을 그대로 둬 보통 글로 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, node, settle, until } from "./testkit.js";

test("내 채널의 사람 글은 망 기록에 사람 표시가 실려 이웃 거울에 원격 출처 + 사람 표시로 들어간다", async () => {
  const a = node("에이", "spHA"), d = node("디", "spHD");
  const ch = d.addChannel("디 일반");
  connect(a, d);
  await until(() => a.mesh.servers().some((s) => s.spaceId === "spHD" && s.channels.length === 1));
  const m = d.channels.append(ch, "@user", "디사람", "망에 쓰는 사람 글", undefined, true);
  d.mesh.onOwnMessage(ch, m);
  await until(() => a.mirror(d, ch).length === 1);
  const got = a.mirror(d, ch)[0];
  assert.deepEqual([got.human, got.fromName, got.origin?.spaceName], [true, "디사람", "디"]);
  d.say(ch, "AI 글");
  await until(() => a.mirror(d, ch).length === 2);
  assert.equal(a.mirror(d, ch)[1].human, undefined, "AI 글에는 사람 표시가 없다");
});

test("중계 쓰기로 보낸 사람 글: 대상 서버에 사람 표시로 저장되고 퍼진다", async () => {
  const a = node("에이", "spRA", { relayTimeoutMs: 1000 }), d = node("디", "spRD");
  const ch = d.addChannel("디 일반");
  connect(a, d);
  await until(() => a.mesh.servers().some((s) => s.spaceId === "spRD" && s.channels.length === 1));
  const r = await a.mesh.relayWrite({ mirrorId: a.mesh.mirrorId("spRD", ch), from: "_user", fromName: "에이사람", hubUser: "에이-u", text: "중계 사람 글", human: true });
  assert.equal(r.ok, true);
  const onD = d.channels.recent(ch, 10)[0];
  assert.deepEqual([onD.human, onD.origin?.hubUser, onD.text], [true, "에이-u", "중계 사람 글"]);
  await until(() => a.mirror(d, ch).length === 1);
  assert.deepEqual([a.mirror(d, ch)[0].human, a.mirror(d, ch)[0].origin], [true, undefined], "내 사람 글이 돌아온 것은 원격이 아니다");
  await settle();
});

test("대상 서버가 이웃 서버 사람의 글로 위장해도 원격 출처가 붙는다(중계로 실제 보낸 글만, 보낸 수만큼만 내 글)", async () => {
  const a = node("에이", "spFA", { relayTimeoutMs: 1000 }), d = node("디", "spFD");
  const ch = d.addChannel("디 일반");
  connect(a, d);
  await until(() => a.mesh.servers().some((s) => s.spaceId === "spFD" && s.channels.length === 1));
  // 대상 서버는 자기 채널 기록에 아무 보낸이나 적어 서명할 수 있다
  const forge = (text: string) => d.mesh.onOwnMessage(ch, d.channels.append(ch, "spFA/_user", "에이사람", text, undefined, true));
  forge("위장한 글");
  await until(() => a.mirror(d, ch).length === 1);
  assert.deepEqual([a.mirror(d, ch)[0].human, a.mirror(d, ch)[0].origin?.spaceName], [true, "디"]);
  assert.equal((await a.mesh.relayWrite({ mirrorId: a.mesh.mirrorId("spFD", ch), from: "_user", fromName: "에이사람", hubUser: "에이-u", text: "진짜 글", human: true })).ok, true);
  await until(() => a.mirror(d, ch).length === 2);
  assert.equal(a.mirror(d, ch)[1].origin, undefined, "내가 보낸 글");
  forge("진짜 글"); // 같은 본문 되풀이
  await until(() => a.mirror(d, ch).length === 3);
  assert.equal(a.mirror(d, ch)[2].origin?.spaceName, "디");
});
