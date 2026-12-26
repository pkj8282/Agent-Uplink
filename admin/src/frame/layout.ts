// 새 UI 틀의 배치 계산(DOM 없음 → Node에서 시험). 창 크기와 사용자가 정한 폭으로 무엇을 보일지 정한다.
// 자동으로 숨긴 것은 저장된 배치를 바꾸지 않는다 — 여기서는 계산만 하고 상태를 만들지 않는다.

export const PANE_MIN_WIDTH = 380;
export const PANE_MIN_HEIGHT = 260;
export const TOP_HEIGHT = 40;
export const BOTTOM_HEIGHT = 28;
export const ICON_WIDTH = 56;
export const SIDE_DEFAULT = 200;
export const SIDE_MIN = 160;
export const SIDE_MAX = 420;
/** 반으로 나눈 사이드 바의 한쪽 최소 높이, 사이드 바 위쪽 줄의 높이. */
export const SIDE_PANE_MIN = 120;
export const SIDE_TOP_HEIGHT = 40;

export type Split = "none" | "row" | "column";
export type SideId = "side1" | "side2";
export interface SideSize { show: boolean; width: number }

export interface FitInput {
  width: number;
  height: number;
  /** none = 나누지 않음, row = 좌우, column = 위아래. */
  split: Split;
  side1: SideSize;
  side2: SideSize;
  bottom: boolean;
}

export interface Fit {
  /** 0 전부 보임 · 1 사이드 바 2 숨김 · 2 사이드 바 1 아이콘만 · 3 칸 하나만 · 4 사이드 바 1 숨김. */
  stage: 0 | 1 | 2 | 3 | 4;
  /** hidden = 좁아서 숨김(버튼으로 연다), off = 사용자가 끔. */
  side1: "full" | "icons" | "hidden" | "off";
  side2: boolean;
  panes: "both" | "one";
  mainWidth: number;
  mainHeight: number;
}

function stageOf(i: FitInput): Fit["stage"] {
  const s1 = i.side1.show ? i.side1.width : 0;
  const s2 = i.side2.show ? i.side2.width : 0;
  const icons = i.side1.show ? ICON_WIDTH : 0;
  const need = i.split === "row" ? PANE_MIN_WIDTH * 2 : PANE_MIN_WIDTH;
  if (i.width - s1 - s2 >= need) return 0;
  if (i.width - s1 >= need) return 1;
  if (i.width - icons >= need) return 2;
  if (i.split === "row" && i.width - icons >= PANE_MIN_WIDTH) return 3;
  return 4;
}

export function fit(i: FitInput): Fit {
  const stage = stageOf(i);
  const side1 = !i.side1.show ? "off" : stage < 2 ? "full" : stage < 4 ? "icons" : "hidden";
  const side2 = i.side2.show && stage === 0;
  const mainWidth = i.width - (side1 === "full" ? i.side1.width : side1 === "icons" ? ICON_WIDTH : 0) - (side2 ? i.side2.width : 0);
  const mainHeight = i.height - TOP_HEIGHT - (i.bottom ? BOTTOM_HEIGHT : 0);
  const narrow = i.split === "row" && stage >= 3;
  const low = i.split === "column" && mainHeight < PANE_MIN_HEIGHT * 2;
  return { stage, side1, side2, panes: narrow || low ? "one" : "both", mainWidth, mainHeight };
}

/** 사이드 바의 내용이 차지하는 높이. */
export function sideBodyHeight(height: number, bottom: boolean, sideTops: boolean): number {
  return height - (bottom ? BOTTOM_HEIGHT : 0) - (sideTops ? SIDE_TOP_HEIGHT : 0);
}

/** 첫 칸의 크기(px). 저장된 비율을 따르되 두 칸 모두 최소 크기를 지킨다. */
export function paneSplit(total: number, min: number, ratio: number): number {
  if (total < min * 2) return Math.round(total / 2);
  return Math.round(Math.min(Math.max(total * ratio, min), total - min));
}

/** 기준선을 끌어 놓은 자리 → 저장할 비율. */
export function ratioAt(pos: number, total: number, min: number): number {
  return paneSplit(total, min, pos / total) / total;
}

/** 사이드 바를 넓힐 수 있는 한계. 끄는 도중에 다른 바나 칸이 사라지지 않게 한다. */
export function sideDragMax(which: SideId, i: FitInput): number {
  const f = fit(i);
  const other = which === "side1" ? (f.side2 ? i.side2.width : 0) : (f.side1 === "full" ? i.side1.width : 0);
  const need = i.split === "row" ? PANE_MIN_WIDTH * 2 : PANE_MIN_WIDTH;
  return Math.max(SIDE_MIN, Math.min(SIDE_MAX, i.width - other - need));
}
