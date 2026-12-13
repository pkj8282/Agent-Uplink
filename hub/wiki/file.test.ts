import { test } from "node:test";
import assert from "node:assert/strict";
import { fileTitle, parseNode, serializeNode } from "./file.js";
import type { WikiContent, WikiItem, WikiSpace } from "../../shared/wiki.js";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const c = (n: number, body: string, more: Partial<WikiContent> = {}): WikiContent => ({ uuid: U(n), rev: 1, title: `글 ${n}`, body, by: "a", byName: "전투-구현", at: 1000 + n, ...more });
const item = (contents: WikiContent[], more: Partial<WikiItem> = {}): WikiItem => ({ kind: "item", uuid: U(99), rev: 2, title: "전투 버그", summary: "전투 중 생기는 문제", at: [1], contents, ...more });

test("왕복: 쓴 그대로 다시 읽힌다(빈 본문·여러 줄·표시 줄 흉내·제목 줄 흉내)", () => {
  const bodies = ["", "한 줄", "둘\n\n셋\n", "## 글 4\n본문이 제목처럼 시작", "<!-- uplink:content {\"uuid\":\"x\"} -->", "\\<!-- uplink:item -->\n\\\\<!-- uplink:", "# 제목\n```lua\nprint('-->')\n```", "  들여쓴 줄\n\t탭"];
  const node = item(bodies.map((b, i) => c(i + 1, b, i === 1 ? { confirmed: { how: "해 봄 -->", by: "a", byName: "A", at: 5 } } : {})));
  const r = parseNode(serializeNode(node));
  assert.deepEqual(r, node);
});

test("바로가기: 좌표 목록이 왕복하고, 이상한 좌표면 손상으로 본다", () => {
  const n = item([c(1, "x", { also: [[0, 1], [2]] })]);
  assert.deepEqual(parseNode(serializeNode(n)), n);
  const t = serializeNode(n);
  assert.deepEqual((parseNode(t.replace("[[0,1],[2]]", "[[0,1,0],[2]]")) as WikiItem).contents[0].also, [[0, 1], [2]]);
  for (const bad of ["5", "[5]", "[[-1]]", '[["a"]]']) assert.equal(parseNode(t.replace("[[0,1],[2]]", bad)), null, bad);
});

test("아공간: 축·값·뜻까지 왕복", () => {
  const s: WikiSpace = { kind: "space", uuid: U(1), rev: 1, title: "지식집", summary: "", axes: [{ id: U(2), name: "분야", note: "어디", values: [{ name: "UI" }, { name: "전투", note: "싸움" }, {}] }, { id: U(3), values: [] }], contents: [c(4, "약속")] };
  assert.deepEqual(parseNode(serializeNode(s)), s);
});

test("사람이 읽는 모양: 제목 줄과 본문이 그대로 보이고, 표시 줄 안의 '>'는 주석을 끊지 않는다", () => {
  const t = serializeNode(item([c(1, "본문", { title: "a --> b" })]));
  assert.match(t, /^# 전투 버그$/m);
  assert.match(t, /^## a --> b$/m);
  for (const l of t.split("\n").filter((x) => x.startsWith("<!--"))) assert.equal(l.indexOf("-->"), l.length - 3, l);
});

test("메모장으로 고친 파일: CRLF·BOM·제목 줄 삭제를 견딘다", () => {
  const t = serializeNode(item([c(1, "하나\n둘")]));
  assert.equal((parseNode("﻿" + t.replace(/\n/g, "\r\n")) as WikiItem).contents[0].body, "하나\n둘");
  assert.equal((parseNode(t.replace("## 글 1\n", "")) as WikiItem).contents[0].body, "하나\n둘");
});

test("손상: 알 수 없으면 null(짐작하지 않음)", () => {
  const good = serializeNode(item([c(1, "x")]));
  const head = (o: object) => `<!-- uplink:item ${JSON.stringify(o)} -->\n# t\n`;
  const base = { v: 1, kind: "item", uuid: U(9), rev: 1, title: "t", summary: "", at: [] };
  assert.ok(parseNode(head(base)));
  for (const bad of ["", "그냥 글", head({ ...base, v: 2 }), head({ ...base, uuid: "../x" }), head({ ...base, at: [-1] }), head({ ...base, at: "0" }), head({ ...base, kind: "x" }), head({ ...base, title: 5 }),
    head({ ...base, kind: "space" }), head({ ...base, kind: "space", axes: [{ id: "x", values: [] }] }), head({ ...base, kind: "space", axes: [{ id: U(1), values: [{ name: 3 }] }] }),
    good.replace('"rev":1', '"rev":"1"'), good + "<!-- uplink:content {깨짐 -->\n", good + "<!-- uplink:content {} -->\n"]) assert.equal(parseNode(bad), null, bad.slice(0, 90));
  assert.deepEqual((parseNode(head({ ...base, at: [1, 0, 0] })) as WikiItem).at, [1], "손으로 적은 끝의 0도 정리");
});

test("fileTitle: Windows가 막는 이름을 피한다", () => {
  assert.equal(fileTitle("문: 왜 안 열려?"), "문_ 왜 안 열려_");
  assert.equal(fileTitle("a/b\\c<d>|\"*"), "a_b_c_d____");
  assert.equal(fileTitle("끝에 점..  "), "끝에 점");
  assert.equal(fileTitle("..\\..\\비밀"), "_.._비밀");
  for (const n of ["CON", "nul", "com1.txt", "LPT9"]) assert.equal(fileTitle(n), "_" + n);
  assert.equal(fileTitle("console"), "console");
  assert.equal(fileTitle("???"), "___");
  assert.equal(fileTitle(" . "), "_");
  assert.equal([...fileTitle("가".repeat(100))].length, 40);
  assert.equal([...fileTitle("😀".repeat(100))].length, 40, "글자를 반으로 자르지 않는다");
});
