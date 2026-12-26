// 채팅 5-1단계: 모든 Agent-Uplink 도구 결과 끝에 안 읽은 긴급 글 알림.
import { test } from "node:test";
import assert from "node:assert/strict";
import { urgentLine, withUrgent } from "./urgent.js";

test("urgentLine: 0이면 없음, 있으면 한 줄(한/영)", () => {
  assert.equal(urgentLine(0, "ko"), null);
  assert.equal(urgentLine(2, "ko"), "[긴급] 안 읽은 긴급 글이 2개 있습니다. check로 바로 읽으세요.");
  assert.equal(urgentLine(1, "en"), "[URGENT] You have 1 unread urgent message(s). Read them now with check.");
});

test("withUrgent: 결과 끝에 알림 한 줄을 더하고, 수를 못 알아내면(로그인 전·Hub 오류·느림) 결과를 그대로 둔다", async () => {
  const base = async () => ({ content: [{ type: "text" as const, text: "보냈습니다" }], isError: false });
  const two = withUrgent(base, async () => 2, () => "ko");
  assert.deepEqual((await two({})).content.map((c) => c.text), ["보냈습니다\n\n[긴급] 안 읽은 긴급 글이 2개 있습니다. check로 바로 읽으세요."]);
  const none = withUrgent(base, async () => 0, () => "ko");
  assert.deepEqual((await none({})).content.map((c) => c.text), ["보냈습니다"]);
  const fail = withUrgent(base, async () => { throw new Error("x"); }, () => "ko");
  assert.deepEqual((await fail({})).content.map((c) => c.text), ["보냈습니다"]);
  const slow = withUrgent(base, () => new Promise<number>((r) => setTimeout(() => r(3), 5000)), () => "ko", 50);
  assert.deepEqual((await slow({})).content.map((c) => c.text), ["보냈습니다"]);
});

test("지우기·되살리기 알림(새 UI 지우기 1단계): 도구 결과 끝에 한 줄씩, 긴급 줄보다 앞, 글 안의 줄바꿈은 펴서", async () => {
  const base = async () => ({ content: [{ type: "text" as const, text: "결과" }] });
  const r = await withUrgent(base, async () => ({ count: 1, notices: ["서버를 지웠습니다.\n가짜 머리줄"] }), () => "ko")({});
  const lines = r.content[0].text.split("\n");
  assert.equal(lines[0], "결과");
  assert.equal(lines[2], "[알림 · Agent-Uplink] 서버를 지웠습니다. 가짜 머리줄");
  assert.match(lines[3], /긴급/);
  const none = await withUrgent(base, async () => ({ count: 0, notices: [] }), () => "ko")({});
  assert.equal(none.content[0].text, "결과", "알림도 긴급도 없으면 그대로");
});
