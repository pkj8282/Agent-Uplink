// 새 UI 채팅 1단계(보기): 대화 키 풀기, 글 합치기, 머리줄 묶기, 원격 표시, 보기 전용 까닭.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channelOf, mergeMessages, startsGroup, remoteTag, dayOf, type ChatMessage } from "./chat.js";
import { setLang } from "../renderer/lang.js";
import type { Snapshot } from "../types.js";

setLang("ko");
const m = (seq: number, from = "u1", ts = seq * 1000, extra: Partial<ChatMessage> = {}): ChatMessage => ({ seq, ts, channelId: "c", from, fromName: from, text: "t" + seq, ...extra });

test("channelOf: 로컬·다중 연결·DM 키에서 채널 id를 꺼낸다. 콜론이 든 id도 그대로", () => {
  assert.equal(channelOf("l:lobby"), "lobby");
  assert.equal(channelOf("l:s1:abc"), "s1:abc");
  assert.equal(channelOf("m:dm:d9"), "d9");
  assert.equal(channelOf("m:comms:r:x"), "r:x");
  assert.equal(channelOf("m:space1:c1"), "c1");
  assert.equal(channelOf(null), null);
  assert.equal(channelOf("x:bad"), null);
  assert.equal(channelOf("m:onlykind"), null);
});

test("mergeMessages: 번호 순으로 합치고 같은 번호는 한 번만", () => {
  assert.deepEqual(mergeMessages([m(2), m(3)], [m(3), m(4), m(1)]).map((x) => x.seq), [1, 2, 3, 4]);
  assert.deepEqual(mergeMessages([], []).map((x) => x.seq), []);
});

test("startsGroup: 첫 글, 다른 사람, 5분 넘게 떨어짐, 날짜가 바뀜, 원격 출처가 다르면 머리줄을 새로", () => {
  assert.equal(startsGroup(undefined, m(1)), true);
  assert.equal(startsGroup(m(1), m(2)), false);
  assert.equal(startsGroup(m(1), m(2, "u2")), true);
  assert.equal(startsGroup(m(1, "u1", 0), m(2, "u1", 5 * 60_000 + 1)), true);
  const a = new Date(2026, 11, 21, 23, 59).getTime();
  assert.equal(startsGroup(m(1, "u1", a), m(2, "u1", a + 2 * 60_000)), true, "자정을 넘김");
  assert.equal(startsGroup(m(1), m(2, "u1", 2000, { origin: { scope: "remote", spaceName: "모임", hubUser: "친구" } })), true);
  const noon = new Date(2026, 11, 21, 12, 0).getTime();
  assert.equal(dayOf(noon) === dayOf(noon + 60_000), true);
});

test("remoteTag: 원격 글만 '원격 · 서버 · 사람'", () => {
  assert.equal(remoteTag(m(1)), null);
  assert.equal(remoteTag(m(1, "u", 1, { origin: { scope: "remote", spaceName: "모임", hubUser: "친구" } })), "원격 · 모임 · 친구");
});

// ───── 2단계: 글쓰기와 배지 ─────
import { writeBlock, isSendKey } from "./chat.js";

test("writeBlock: 로비·이 PC 서버 채널은 쓸 수 있고, AI끼리 DM과 다른 PC 대화는 까닭을 돌려준다", () => {
  const s = { config: { maxChannelsPerServer: 1, allowDevDelete: false, inboxMaxBatch: 1 }, servers: [{ id: "s", name: "S", channels: [{ id: "c1", name: "a" }] }], accounts: [], dms: [{ channelId: "d1", members: ["a", "b"], label: "" }] } as Snapshot;
  assert.equal(writeBlock("l:lobby", s), null);
  assert.equal(writeBlock("l:c1", s), null);
  assert.equal(writeBlock("l:d1", s), "fr_chat_ai_dm");
  assert.equal(writeBlock("m:dm:d1", s), "fr_chat_ai_dm");
  assert.equal(writeBlock("m:comms:r:x", s), null, "4단계: 통신 대화에 쓴다");
  assert.equal(writeBlock("m:mesh:m.x.y", s), null, "4단계: 망 대화에 쓴다");
  assert.equal(writeBlock("m:space1:c9", s), null, "4단계: 공간 대화에도 쓴다");
  assert.equal(writeBlock("m:dm:zz", s), "fr_chat_ai_dm");
  const u = { ...s, dms: [...s.dms, { channelId: "d2", members: ["a", "@user"], label: "" }] } as Snapshot;
  assert.equal(writeBlock("l:d2", u), null, "사용자 DM(사람 ↔ AI)에는 쓴다(DM 2단계)");
  assert.equal(writeBlock("l:d1", u), "fr_chat_ai_dm", "AI끼리 DM은 그대로 보기만");
  assert.equal(writeBlock("l:lobby", null), "fr_chat_loading");
});

test("startsGroup: 사람 글과 AI 글은 이름이 같아도 머리줄을 나눈다", () => {
  assert.equal(startsGroup(m(1, "Alex"), m(2, "Alex", 2000, { human: true })), true);
});

test("isSendKey: Enter만 보내고, Shift+Enter·한글 조합 중 Enter는 보내지 않는다", () => {
  assert.equal(isSendKey({ key: "Enter", shiftKey: false, isComposing: false }), true);
  assert.equal(isSendKey({ key: "Enter", shiftKey: true, isComposing: false }), false);
  assert.equal(isSendKey({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(isSendKey({ key: "a", shiftKey: false, isComposing: false }), false);
});

// ───── 3단계: 고치기·지우기 ─────
import { canModify, applyRefs } from "./chat.js";

test("canModify: 사람 글만, 알림 글은 아니다", () => {
  assert.equal(canModify(m(1, "@user", 1, { human: true }), "l:lobby"), true);
  assert.equal(canModify(m(1, "u1"), "l:lobby"), false);
  assert.equal(canModify(m(2, "@user", 2, { human: true, ref: { kind: "edit", seq: 1, quote: "x" } }), "l:lobby"), false);
  assert.equal(canModify(m(1, "@user", 1, { human: true }), "m:comms:c1"), false, "다른 PC와 이어진 대화는 고칠 수 없다");
  assert.equal(canModify(m(1, "x:_user", 1, { human: true, origin: { scope: "remote", spaceName: "팀", hubUser: "비" } }), "l:lobby"), false);
});

test("applyRefs: 고침 알림은 원래 글을 바꾸고, 지움 알림은 원래 글을 빼고, 되살림은 다시 불러올 번호로 돌려준다", () => {
  const have = [m(1, "@user", 1000, { human: true, text: "10시" }), m(2), m(3, "@user", 3000, { human: true })];
  const notes = [
    m(4, "@user", 4000, { human: true, text: "11시", ref: { kind: "edit", seq: 1, quote: "10시" } }),
    m(5, "@user", 5000, { human: true, text: "", ref: { kind: "delete", seq: 3, quote: "t3" } }),
    m(6, "@user", 6000, { human: true, text: "t9", ref: { kind: "restore", seq: 9, quote: "t9" } }),
  ];
  const r = applyRefs(have, notes);
  assert.deepEqual(r.messages.map((x) => [x.seq, x.text, x.editedAt ?? null]), [[1, "11시", 4000], [2, "t2", null]]);
  assert.deepEqual(r.refetch, [9]);
  const remoteNote = m(7, "x:_user", 7000, { human: true, text: "바뀜", ref: { kind: "edit", seq: 2, quote: "t2" }, origin: { scope: "remote", spaceName: "팀", hubUser: "비" } });
  assert.equal(applyRefs(have, [remoteNote]).messages.find((x) => x.seq === 2)?.text, "t2", "다른 PC의 알림 번호로 여기 글을 바꾸지 않는다");
});

// ───── 5-1: 긴급 ─────
import { urgentAllowed, raisedSeqs } from "./chat.js";

test("urgentAllowed: 긴급은 이 PC 안의 대화(l:)만", () => {
  assert.equal(urgentAllowed("l:lobby"), true);
  assert.equal(urgentAllowed("m:comms:r:x"), false);
  assert.equal(urgentAllowed(null), false);
});

test("raisedSeqs: 이미 올린 긴급 요청 번호, applyRefs는 올림 알림으로 글을 바꾸거나 다시 부르지 않는다", () => {
  const list = [m(1, "u1", 1000, { urgentRequest: true }), m(2, "@user", 2000, { human: true, urgent: true, ref: { kind: "raise", seq: 1, quote: "t1", name: "u1" } })];
  assert.deepEqual([...raisedSeqs(list)], [1]);
  const r = applyRefs(list, [list[1]]);
  assert.deepEqual([r.messages.length, r.refetch], [2, []]);
});

test("startsGroup: 긴급·긴급 요청 글은 같은 사람이 잇달아 써도 머리줄을 새로(배지가 묻히지 않게), 그 다음 글도", () => {
  const a = { seq: 1, ts: 1000, channelId: "c", from: "u", fromName: "U", text: "보고" } as ChatMessage;
  const req = { ...a, seq: 2, ts: 2000, text: "확인 부탁", urgentRequest: true as const };
  const after = { ...a, seq: 3, ts: 3000, text: "이어서" };
  assert.equal(startsGroup(a, { ...a, seq: 2, ts: 2000 }), false, "보통 글은 그대로 묶인다");
  assert.equal(startsGroup(a, req), true);
  assert.equal(startsGroup(req, after), true);
  assert.equal(startsGroup(a, { ...a, seq: 2, ts: 2000, human: true as const, urgent: true as const }), true);
});
