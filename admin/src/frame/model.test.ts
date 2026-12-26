// 새 UI 틀의 탭·칸 상태와 저장 형식(설계 2-2, 4-1, 4-4).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeTab, addTab, closeTab, defaultFrame, featuresInBottom, focusPane, openScreen, parseFrame, resetFrame, selectTab,
  serializeFrame, splitSide, setBars, setPaneScreen, setRatio, setSplit, type FrameState,
} from "./model.js";

const panes = (s: FrameState) => activeTab(s).panes.map((p) => [p.screen, p.chat]);

test("처음: 나누지 않은 채팅 탭 하나, 사이드 바 1은 목록·2는 참여자, 하단 바 켜짐", () => {
  const s = defaultFrame();
  assert.equal(s.tabs.length, 1);
  assert.equal(activeTab(s).split, "none");
  assert.deepEqual(panes(s), [["chat", null]]);
  assert.deepEqual([s.bars.side1.parts, s.bars.side2.parts, s.bars.side1.show, s.bars.side2.show, s.bars.bottom], [["features", "lists"], ["people"], true, true, true]);
});

test("나누면 칸이 둘이 되고, 새 칸이 쓰던 칸이 된다", () => {
  const s = setSplit(openScreen(defaultFrame(), "chat", "l:lobby"), "row");
  assert.deepEqual(panes(s), [["chat", "l:lobby"], ["chat", null]]);
  assert.equal(activeTab(s).active, 1);
});

test("좌우 ↔ 위아래: 칸(id·화면·대화)과 비율, 쓰던 칸이 그대로다", () => {
  const row = setRatio(setPaneScreen(setSplit(defaultFrame(), "row"), 0, "wiki"), 0.3);
  const col = setSplit(row, "column");
  assert.equal(activeTab(col).split, "column");
  assert.deepEqual({ ...activeTab(col), split: "row" }, activeTab(row));
});

test("나누지 않음으로 돌아가면 쓰던 칸이 남는다", () => {
  const two = setPaneScreen(setSplit(defaultFrame(), "row"), 1, "wiki");
  assert.deepEqual(panes(setSplit(focusPane(two, 1), "none")), [["wiki", null]]);
  const kept = setSplit(focusPane(two, 0), "none");
  assert.deepEqual(panes(kept), [["chat", null]]);
  assert.equal(activeTab(kept).active, 0);
});

test("목록에서 연 화면은 쓰던 칸에만 열린다", () => {
  const s = openScreen(focusPane(setSplit(defaultFrame(), "row"), 0), "chat", "l:a");
  assert.deepEqual(panes(s), [["chat", "l:a"], ["chat", null]]);
});

test("칸의 화면을 바꿨다 돌아와도 고른 대화가 남는다", () => {
  const s = setPaneScreen(setPaneScreen(openScreen(defaultFrame(), "chat", "l:a"), 0, "wiki"), 0, "chat");
  assert.deepEqual(panes(s), [["chat", "l:a"]]);
});

test("탭은 서로 독립이다: 한 탭에서 나눠도 다른 탭은 그대로", () => {
  const first = defaultFrame();
  const s = setSplit(addTab(first), "row");
  assert.equal(s.tabs.length, 2);
  assert.equal(s.activeTab, s.tabs[1].id);
  assert.deepEqual(activeTab(selectTab(s, first.tabs[0].id)), first.tabs[0]);
});

test("탭 닫기: 쓰던 탭을 닫으면 오른쪽, 없으면 왼쪽 탭으로. 다른 탭을 닫으면 쓰던 탭 유지", () => {
  const s = addTab(addTab(defaultFrame()));
  const [a, b, c] = s.tabs.map((t) => t.id);
  assert.equal(closeTab(selectTab(s, b), b).activeTab, c);
  assert.equal(closeTab(s, c).activeTab, b);
  assert.equal(closeTab(s, a).activeTab, c);
});

test("마지막 탭을 닫으면 새 기본 탭이 생긴다(id는 다시 쓰지 않는다)", () => {
  const s = defaultFrame();
  const n = closeTab(setSplit(s, "row"), s.activeTab);
  assert.equal(n.tabs.length, 1);
  assert.deepEqual(panes(n), [["chat", null]]);
  assert.notEqual(n.activeTab, s.activeTab);
});

test("없는 탭·칸에 대한 동작은 아무것도 바꾸지 않는다", () => {
  const s = defaultFrame();
  assert.deepEqual(selectTab(s, 999), s);
  assert.deepEqual(closeTab(s, 999), s);
  assert.deepEqual(focusPane(s, 1), s);
  assert.deepEqual(setPaneScreen(s, 1, "wiki"), s);
});

test("저장 → 다시 열기: 탭·칸·방향·비율·바가 그대로다", () => {
  let s = setRatio(setSplit(openScreen(defaultFrame(), "chat", "l:a"), "column"), 0.62);
  s = setBars(addTab(s), { bottom: false, sideTops: false, side1: { ...s.bars.side1, width: 260, parts: ["features", "people"] } });
  assert.deepEqual(parseFrame(serializeFrame(s)), s);
});

test("다시 연 뒤 만든 탭의 id가 저장된 것과 겹치지 않는다", () => {
  const s = addTab(parseFrame(serializeFrame(setSplit(defaultFrame(), "row"))));
  const ids = [...s.tabs.map((t) => t.id), ...s.tabs.flatMap((t) => t.panes.map((p) => p.id))];
  assert.equal(new Set(ids).size, ids.length);
});

test("깨졌거나 모르는 값이 있으면 기본 배치로 연다", () => {
  const good = JSON.parse(serializeFrame(setSplit(defaultFrame(), "row"))) as any;
  const bad = (f: (j: any) => void) => { const j = structuredClone(good); f(j); return JSON.stringify(j); };
  const cases: (string | null)[] = [
    null, "", "{", "null", "[]", "{}",
    bad((j) => { j.v = 99; }),
    bad((j) => { j.tabs = []; }),
    bad((j) => { j.tabs[0].panes[0].screen = "nope"; }),
    bad((j) => { j.tabs[0].panes[0].chat = 5; }),
    bad((j) => { j.tabs[0].panes.pop(); }), // 나눴는데 칸이 하나
    bad((j) => { j.tabs[0].split = "none"; }), // 안 나눴는데 칸이 둘
    bad((j) => { j.tabs[0].split = "diagonal"; }),
    bad((j) => { j.tabs[0].ratio = "0.5"; }),
    bad((j) => { j.tabs[0].ratio = 7; }),
    bad((j) => { j.tabs[0].active = 2; }),
    bad((j) => { j.activeTab = 12345; }),
    bad((j) => { j.tabs.push(j.tabs[0]); }), // 겹친 id
    bad((j) => { j.bars.side1.width = -10; }),
    bad((j) => { j.bars.side2.content = "x"; }),
    bad((j) => { j.bars.bottom = "yes"; }),
    bad((j) => { delete j.bars; }),
  ];
  for (const c of cases) assert.deepEqual(parseFrame(c), defaultFrame(), String(c));
});

test("기본 배치로: 탭과 바가 모두 처음으로 돌아간다(id는 다시 쓰지 않는다)", () => {
  const s = setBars(setSplit(addTab(defaultFrame()), "row"), { bottom: false });
  const r = resetFrame(s);
  assert.deepEqual(r.bars, defaultFrame().bars);
  assert.deepEqual(panes(r), [["chat", null]]);
  assert.equal(r.tabs.length, 1);
  assert.equal(s.tabs.some((t) => t.id === r.tabs[0].id), false);
});

test("사이드 바 내용 셋: 고른 것만 정해진 순서로 저장되고 다시 열린다", () => {
  const d = defaultFrame();
  const s = setBars(d, { side2: { ...d.bars.side2, parts: ["features", "people"] } });
  assert.deepEqual(parseFrame(serializeFrame(s)), s);
});

test("내용이 두 가지였던 때 저장한 배치: nav는 버튼+목록, people은 참여자 — 초기화하지 않는다", () => {
  const old = JSON.parse(serializeFrame(setSplit(defaultFrame(), "row"))) as any;
  old.bars.side1 = { show: true, width: 260, content: "people" };
  old.bars.side2 = { show: true, width: 200, content: "nav" };
  const s = parseFrame(JSON.stringify(old));
  assert.deepEqual([activeTab(s).split, s.bars.side1.width, s.bars.side1.parts, s.bars.side2.parts], ["row", 260, ["people"], ["features", "lists"]]);
});

test("새 내용 칸이 깨졌으면 기본 배치", () => {
  const good = JSON.parse(serializeFrame(defaultFrame())) as any;
  for (const parts of [null, "lists", ["x"], ["lists", "lists"]]) {
    const j = structuredClone(good);
    j.bars.side1.parts = parts;
    j.bars.bottom = false;
    assert.deepEqual(parseFrame(JSON.stringify(j)), defaultFrame(), JSON.stringify(parts));
  }
});

const side = (s: FrameState, id: "side1" | "side2", patch: Partial<FrameState["bars"]["side1"]>) => setBars(s, { [id]: { ...s.bars[id], ...patch } });

test("기능 버튼 자리: 처음은 사이드 바, 하단 바로 바꾸면 저장된다. 예전 저장에는 없어도 그대로 연다", () => {
  const d = defaultFrame();
  assert.equal(d.bars.featureBar, "side");
  const s = setBars(d, { featureBar: "bottom" });
  assert.equal(s.bars.featureBar, "bottom");
  assert.deepEqual(parseFrame(serializeFrame(s)), s);
  const old = JSON.parse(serializeFrame(setBars(d, { sideTops: false }))) as any;
  delete old.bars.featureBar;
  assert.deepEqual([parseFrame(JSON.stringify(old)).bars.featureBar, parseFrame(JSON.stringify(old)).bars.sideTops], ["side", false]);
  old.bars.featureBar = "top";
  assert.deepEqual(parseFrame(JSON.stringify(old)), defaultFrame());
});

test("기능 버튼이 어디에도 없게 하는 설정은 받지 않는다(H6)", () => {
  const d = defaultFrame();
  assert.equal(side(d, "side1", { show: false }), d);
  assert.equal(side(d, "side1", { parts: ["lists"] }), d);
  // 다른 사이드 바에 먼저 넣으면 끌 수 있다
  const two = side(d, "side2", { parts: ["features", "people"] });
  assert.equal(side(two, "side1", { show: false }).bars.side1.show, false);
  // 하단 바 자리: 하단 바를 끌 수 없고, 사이드 바는 모두 꺼도 된다
  const bottom = setBars(d, { featureBar: "bottom" });
  assert.equal(setBars(bottom, { bottom: false }), bottom);
  assert.equal(side(bottom, "side1", { show: false }).bars.side1.show, false);
  // 하단 바가 꺼져 있으면 하단 자리를 고를 수 없고, 사이드에 버튼이 없으면 사이드 자리를 고를 수 없다
  const noBottom = setBars(d, { bottom: false });
  assert.equal(setBars(noBottom, { featureBar: "bottom" }), noBottom);
  const noSide = side(bottom, "side1", { parts: ["lists"] });
  assert.equal(setBars(noSide, { featureBar: "side" }), noSide);
});

test("버튼이 있는 사이드 바가 좁아서 숨었거나 예전 배치에 버튼이 없으면 하단 바에 보인다(저장은 그대로)", () => {
  const d = defaultFrame().bars;
  assert.equal(featuresInBottom(d, { side1: "full", side2: true }), false);
  assert.equal(featuresInBottom(d, { side1: "hidden", side2: false }), false); // 서랍으로 연다
  const only2 = { ...d, side1: { ...d.side1, parts: ["lists" as const] }, side2: { ...d.side2, parts: ["features" as const] } };
  assert.equal(featuresInBottom(only2, { side1: "full", side2: true }), false);
  assert.equal(featuresInBottom(only2, { side1: "full", side2: false }), true);
  const none = { ...d, side1: { ...d.side1, show: false }, side2: { ...d.side2, show: false }, bottom: false };
  assert.equal(featuresInBottom(none, { side1: "off", side2: false }), true);
  assert.equal(featuresInBottom({ ...d, featureBar: "bottom" }, { side1: "full", side2: true }), true);
});

test("사이드 바 반 나누기: 처음엔 꺼져 있고, 켠 설정과 아래 칸 내용은 저장된다", () => {
  const d = defaultFrame();
  assert.deepEqual([d.bars.side1.split, d.bars.side2.split], [{ on: false, parts: ["people"], ratio: 0.5 }, { on: false, parts: ["lists"], ratio: 0.5 }]);
  const s = side(d, "side2", { split: { on: true, parts: ["features", "lists"], ratio: 0.3 } });
  assert.deepEqual(parseFrame(serializeFrame(s)), s);
});

test("반 나누기가 없던 때 저장한 배치는 초기화하지 않고 그대로 연다", () => {
  const old = JSON.parse(serializeFrame(setSplit(setBars(defaultFrame(), { sideTops: false }), "row"))) as any;
  delete old.bars.side1.split;
  delete old.bars.side2.split;
  old.bars.side1.width = 260;
  const s = parseFrame(JSON.stringify(old));
  assert.deepEqual([activeTab(s).split, s.bars.sideTops, s.bars.side1.width, s.bars.side1.split.on], ["row", false, 260, false]);
});

test("반 나누기 값이 깨졌으면 기본 배치", () => {
  const good = JSON.parse(serializeFrame(defaultFrame())) as any;
  for (const split of [null, 1, { on: "yes", parts: [], ratio: 0.5 }, { on: true, ratio: 0.5 }, { on: true, parts: ["x"], ratio: 0.5 }, { on: true, parts: [], ratio: 2 }]) {
    const j = structuredClone(good);
    j.bars.side1.split = split;
    j.bars.sideTops = false;
    assert.deepEqual(parseFrame(JSON.stringify(j)), defaultFrame(), JSON.stringify(split));
  }
});

test("아래 칸의 기능 버튼도 자리로 친다: 마지막 자리면 나누기를 끌 수 없고, 하단 바로 보내지 않는다", () => {
  const d = defaultFrame();
  const split = { on: true, parts: ["features" as const], ratio: 0.5 };
  const lower = side(side(d, "side2", { split }), "side1", { parts: ["lists"] });
  assert.deepEqual(lower.bars.side1.parts, ["lists"]);
  assert.equal(side(lower, "side2", { split: { ...split, on: false } }), lower);
  assert.equal(featuresInBottom(lower.bars, { side1: "full", side2: true }), false);
  assert.equal(featuresInBottom(lower.bars, { side1: "full", side2: false }), true);
});

test("반 나누기를 켜면 아래 칸이 이미 보이는 것과 겹치지 않는다. 끄면 옮긴 것이 돌아온다", () => {
  const d = defaultFrame();
  // 사이드 바 1: 남는 것이 없으니 위 칸의 마지막 것(목록)을 아래 칸으로 옮긴다
  const one = setBars(d, { side1: splitSide(d.bars, "side1", true) });
  assert.deepEqual([one.bars.side1.split.on, one.bars.side1.parts, one.bars.side1.split.parts], [true, ["features"], ["lists"]]);
  const off = setBars(one, { side1: splitSide(one.bars, "side1", false) });
  assert.deepEqual([off.bars.side1.split.on, off.bars.side1.parts], [false, ["features", "lists"]]);
  const again = setBars(off, { side1: splitSide(off.bars, "side1", true) });
  assert.deepEqual([again.bars.side1.parts, again.bars.side1.split.parts], [["features"], ["lists"]]);
  // 사이드 바 2: 옮길 것이 없으면 아래 칸은 비운다
  const two = setBars(d, { side2: splitSide(d.bars, "side2", true) });
  assert.deepEqual([two.bars.side2.parts, two.bars.side2.split.parts], [["people"], []]);
  // 다른 사이드 바가 꺼져 있어 안 보이는 것은 아래 칸에 넣는다
  const alone = setBars(setBars(d, { featureBar: "bottom" }), { side1: { ...d.bars.side1, show: false } });
  assert.deepEqual(splitSide(alone.bars, "side2", true).split.parts, ["lists"]);
  // 버튼이 하단 바에 있으면 기능 버튼 칸은 옮길 것으로 치지 않는다(위 칸이 비어 보이지 않게)
  const low = splitSide(setBars(d, { featureBar: "bottom" }).bars, "side1", true);
  assert.deepEqual([low.parts, low.split.parts], [["features", "lists"], []]);
});

test("사용자가 고른 아래 칸 내용은 겹쳐도 그대로 둔다", () => {
  const d = defaultFrame();
  const s = side(d, "side2", { split: { on: false, parts: ["people"], ratio: 0.5 } });
  assert.deepEqual(splitSide(s.bars, "side2", true).split.parts, ["people"]);
});
