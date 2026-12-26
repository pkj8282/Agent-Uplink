// 새 UI 틀의 배치 계산: 좁거나 낮은 창에서 무엇을 숨기는가(설계 2-5, 4-3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fit, paneSplit, ratioAt, sideBodyHeight, sideDragMax, type FitInput } from "./layout.js";

const base: FitInput = { width: 1280, height: 800, split: "none", side1: { show: true, width: 200 }, side2: { show: true, width: 200 }, bottom: true };
const stageAt = (width: number, split: FitInput["split"]) => fit({ ...base, width, split }).stage;

test("좌우로 나눔: 폭 경계 1160·960·816·436에서 한 단계씩 숨긴다", () => {
  assert.deepEqual([1160, 1159, 960, 959, 816, 815, 436, 435].map((w) => stageAt(w, "row")), [0, 1, 1, 2, 2, 3, 3, 4]);
});

test("나누지 않음·위아래: 폭 경계 780·580·436, '칸 하나만' 단계는 건너뛴다", () => {
  for (const split of ["none", "column"] as const) {
    assert.deepEqual([780, 779, 580, 579, 436, 435].map((w) => stageAt(w, split)), [0, 1, 1, 2, 2, 4]);
  }
});

test("단계마다 보이는 것: 사이드 바 2 → 사이드 바 1 아이콘 → 칸 하나 → 사이드 바 1 숨김", () => {
  const view = (width: number) => { const f = fit({ ...base, width, split: "row" }); return [f.side1, f.side2, f.panes]; };
  assert.deepEqual(view(1200), ["full", true, "both"]);
  assert.deepEqual(view(1000), ["full", false, "both"]);
  assert.deepEqual(view(900), ["icons", false, "both"]);
  assert.deepEqual(view(600), ["icons", false, "one"]);
  assert.deepEqual(view(400), ["hidden", false, "one"]);
});

test("위아래로 나눈 창은 높이 588부터 두 칸, 그보다 낮으면 한 칸(하단 바를 끄면 560)", () => {
  const panes = (height: number, bottom = true) => fit({ ...base, split: "column", height, bottom }).panes;
  assert.deepEqual([panes(588), panes(587), panes(560, false), panes(559, false)], ["both", "one", "both", "one"]);
});

test("낮은 창은 좌우로 나눈 칸을 숨기지 않는다", () => {
  assert.equal(fit({ ...base, split: "row", height: 440 }).panes, "both");
});

test("좁으면서 낮으면 두 규칙이 함께 적용된다", () => {
  const f = fit({ ...base, split: "column", width: 500, height: 480 });
  assert.deepEqual([f.side1, f.side2, f.panes], ["icons", false, "one"]);
});

test("사용자가 끈 사이드 바는 자리를 차지하지 않고 자동으로 나타나지도 않는다", () => {
  const f = fit({ ...base, width: 760, split: "row", side1: { show: false, width: 200 }, side2: { show: false, width: 200 } });
  assert.deepEqual([f.stage, f.side1, f.side2, f.panes, f.mainWidth], [0, "off", false, "both", 760]);
  assert.equal(fit({ ...base, width: 400, side1: { show: false, width: 200 } }).side1, "off");
});

test("메인 크기 = 창에서 보이는 바를 뺀 나머지", () => {
  const f = fit({ ...base, split: "row" });
  assert.deepEqual([f.mainWidth, f.mainHeight], [880, 732]);
  assert.equal(fit({ ...base, width: 600, split: "row" }).mainWidth, 544);
});

test("넓힌 사이드 바는 그 폭으로 계산한다", () => {
  assert.equal(fit({ ...base, width: 1200, split: "row", side1: { show: true, width: 300 } }).stage, 1);
});

test("칸 비율: 저장된 비율대로 나누되 최소 크기를 지킨다", () => {
  assert.equal(paneSplit(1000, 380, 0.5), 500);
  assert.equal(paneSplit(1000, 380, 0.1), 380);
  assert.equal(paneSplit(1000, 380, 0.9), 620);
  assert.equal(paneSplit(700, 380, 0.9), 350); // 둘 다 최소를 못 지키면 반씩
});

test("기준선을 끈 자리 → 비율(최소 크기 안쪽으로)", () => {
  assert.equal(ratioAt(400, 1000, 380), 0.4);
  assert.equal(ratioAt(10, 1000, 380), 0.38);
  assert.equal(ratioAt(990, 1000, 380), 0.62);
});

test("사이드 바를 끌 때의 한계: 칸이 최소 폭보다 좁아져 다른 바가 사라지지 않을 만큼만", () => {
  assert.equal(sideDragMax("side1", { ...base, split: "row" }), 320); // 1280 - 200 - 760
  assert.equal(sideDragMax("side2", { ...base, width: 2000 }), 420); // 절대 한계
  assert.equal(sideDragMax("side1", { ...base, width: 1000, split: "row" }), 240); // 사이드 바 2가 이미 숨음
});

test("사이드 바를 나눌 수 있는 높이 = 창에서 하단 바와 위쪽 줄을 뺀 것", () => {
  assert.deepEqual([sideBodyHeight(800, true, true), sideBodyHeight(800, false, true), sideBodyHeight(800, true, false)], [732, 760, 772]);
});
