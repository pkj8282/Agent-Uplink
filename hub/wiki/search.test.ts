import { test } from "node:test";
import assert from "node:assert/strict";
import { searchWiki, snippet } from "./search.js";
import type { WikiContent, WikiItem } from "../../shared/wiki.js";

let n = 0;
const c = (title: string, body: string, more: Partial<WikiContent> = {}): WikiContent => ({ uuid: `c${n}`, rev: 1, title, body, by: "a", byName: "A", at: ++n, ...more });
const item = (title: string, summary: string, ...contents: WikiContent[]): WikiItem => ({ kind: "item", uuid: `i${++n}`, rev: 1, title, summary, at: [], contents });
const titles = (q: string, ...items: WikiItem[]) => searchWiki(items, q).hits.map((h) => h.content.title);

test("한국어 두 글자와 조사 붙은 말도 찾는다", () => {
  const i = item("문", "", c("문이 안 열림", "스크립트가 서버에서만 돈다"), c("벽이 뚫림", "x"));
  assert.deepEqual(titles("열림", i), ["문이 안 열림"]);
  assert.deepEqual(titles("서버", i), ["문이 안 열림"]);
  assert.deepEqual(titles("없는말", i), []);
  assert.deepEqual(titles("   ", i), []);
});

test("순서: 맞은 말이 많은 것 → 제목 → 요소 제목·설명 → 본문 → 확인됨 → 최근", () => {
  const k = { how: "h", by: "a", byName: "A", at: 1 };
  assert.deepEqual(titles("칼 판정", item("전투", "", c("본문만", "칼 이야기와 판정 이야기"), c("칼", "x"))), ["본문만", "칼"]);
  assert.deepEqual(titles("칼", item("전투", "", c("본문", "칼"), c("칼 제목", ""))), ["칼 제목", "본문"]);
  assert.deepEqual(titles("칼", item("무기", "", c("본문", "칼")), item("칼 문제", "", c("요소", "x"))), ["요소", "본문"]);
  assert.deepEqual(titles("칼", item("전투", "", c("확인", "칼", { confirmed: k }), c("최근", "칼"))), ["확인", "최근"]);
  assert.deepEqual(titles("칼", item("전투", "", c("옛", "칼"), c("새", "칼"))), ["새", "옛"]);
});

test("대소문자·전각·자모 풀어쓰기를 같게 본다", () => {
  const i = item("x", "", c("BindToClose 저장", ""), c("ＡＢＣ", ""), c("문".normalize("NFD"), ""));
  assert.deepEqual(titles("bindtoclose", i), ["BindToClose 저장"]);
  assert.deepEqual(titles("abc", i), ["ＡＢＣ"]);
  assert.deepEqual(titles("문", i).length, 1);
});

test("10개까지만 주고 전체 개수를 알려 준다. 긴 질문은 앞 20낱말만", () => {
  const i = item("x", "", ...Array.from({ length: 30 }, (_, k) => c(`칼 ${k}`, "")));
  const r = searchWiki([i], "칼");
  assert.equal(r.hits.length, 10);
  assert.equal(r.total, 30);
  assert.equal(searchWiki([i], Array.from({ length: 500 }, (_, k) => `w${k}`).join(" ")).words, 20);
});

test("snippet: 맞은 곳 둘레를 한 줄로, 앞뒤를 자르면 … 표시", () => {
  const body = `${"가".repeat(200)}\n여기 정답 있음\n${"나".repeat(200)}`;
  const s = snippet(body, ["정답"]);
  assert.match(s, /^….*여기 정답 있음.*…$/);
  assert.ok([...s].length <= 130 && !s.includes("\n"));
  assert.equal(snippet("짧은 글", ["없음"]), "짧은 글");
});
