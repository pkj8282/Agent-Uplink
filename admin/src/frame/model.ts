// 새 UI 틀의 상태: 탭(독립된 작업 공간) → 칸(최대 둘) → 화면. 모두 순수 함수라 Node에서 시험한다.
import { SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, type Fit, type SideId, type Split } from "./layout.js";

export const SCREENS = ["chat", "wiki", "manage", "trash", "settings"] as const;
export type ScreenId = (typeof SCREENS)[number];
/** 사이드 바에 넣을 수 있는 것. 고른 것을 이 순서로 위에서부터 쌓는다. */
export const SIDE_CONTENTS = ["features", "lists", "people"] as const;
export type SideContent = (typeof SIDE_CONTENTS)[number];

export interface PaneState {
  id: number;
  screen: ScreenId;
  /** 채팅에서 고른 대화(lists.ts의 key). 다른 화면을 보는 동안에도 남는다. */
  chat: string | null;
}
export interface TabState {
  id: number;
  split: Split;
  /** 첫 칸이 차지하는 비율. 방향을 바꿔도 같다. */
  ratio: number;
  /** 마지막으로 쓴 칸. */
  active: 0 | 1;
  panes: PaneState[];
}
/** 사이드 바를 위아래로 반 나누기. parts는 아래 칸의 내용, ratio는 위 칸의 비율. 꺼도 고른 값은 남는다. */
export interface SideSplit { on: boolean; parts: SideContent[]; ratio: number }
export interface SideState { show: boolean; width: number; parts: SideContent[]; split: SideSplit }
/** 기능 전환 버튼의 자리(H5). */
export const FEATURE_BARS = ["side", "bottom"] as const;
export type FeatureBar = (typeof FEATURE_BARS)[number];
export interface Bars { side1: SideState; side2: SideState; sideTops: boolean; bottom: boolean; featureBar: FeatureBar }
export interface FrameState { tabs: TabState[]; activeTab: number; nextId: number; bars: Bars }

const VERSION = 1;

function newTab(id: number): TabState {
  return { id, split: "none", ratio: 0.5, active: 0, panes: [{ id: id + 1, screen: "chat", chat: null }] };
}

function freshFrame(firstId: number): FrameState {
  return {
    tabs: [newTab(firstId)],
    activeTab: firstId,
    nextId: firstId + 2,
    bars: {
      side1: { show: true, width: SIDE_DEFAULT, parts: ["features", "lists"], split: { on: false, parts: ["people"], ratio: 0.5 } },
      side2: { show: true, width: SIDE_DEFAULT, parts: ["people"], split: { on: false, parts: ["lists"], ratio: 0.5 } },
      sideTops: true,
      bottom: true,
      featureBar: "side",
    },
  };
}

export function defaultFrame(): FrameState {
  return freshFrame(1);
}

/** 기본 배치로. 열려 있던 화면과 섞이지 않게 id는 이어서 쓴다. */
export function resetFrame(s: FrameState): FrameState {
  return freshFrame(s.nextId);
}

export function activeTab(s: FrameState): TabState {
  return s.tabs.find((t) => t.id === s.activeTab)!;
}

function updateTab(s: FrameState, patch: Partial<TabState>): FrameState {
  return { ...s, tabs: s.tabs.map((t) => (t.id === s.activeTab ? { ...t, ...patch } : t)) };
}

export function addTab(s: FrameState): FrameState {
  const t = newTab(s.nextId);
  return { ...s, tabs: [...s.tabs, t], activeTab: t.id, nextId: s.nextId + 2 };
}

export function selectTab(s: FrameState, id: number): FrameState {
  return s.tabs.some((t) => t.id === id) ? { ...s, activeTab: id } : s;
}

export function closeTab(s: FrameState, id: number): FrameState {
  const at = s.tabs.findIndex((t) => t.id === id);
  if (at < 0) return s;
  if (s.tabs.length === 1) return addTab({ ...s, tabs: [] });
  const tabs = s.tabs.filter((t) => t.id !== id);
  return { ...s, tabs, activeTab: s.activeTab === id ? tabs[Math.min(at, tabs.length - 1)].id : s.activeTab };
}

/** 쓰던 탭을 나누거나 방향을 바꾼다. 두 칸 사이에서 방향만 바꾸면 칸은 그대로다. */
export function setSplit(s: FrameState, split: Split): FrameState {
  const t = activeTab(s);
  if (split === t.split) return s;
  if (split === "none") return updateTab(s, { split, active: 0, panes: [t.panes[t.active]] });
  if (t.split !== "none") return updateTab(s, { split });
  const added: PaneState = { id: s.nextId, screen: "chat", chat: null };
  return { ...updateTab(s, { split, active: 1, panes: [...t.panes, added] }), nextId: s.nextId + 1 };
}

export function focusPane(s: FrameState, index: 0 | 1): FrameState {
  const t = activeTab(s);
  return index < t.panes.length && index !== t.active ? updateTab(s, { active: index }) : s;
}

function patchPane(s: FrameState, index: number, patch: Partial<PaneState>): FrameState {
  const t = activeTab(s);
  return index < t.panes.length ? updateTab(s, { panes: t.panes.map((p, i) => (i === index ? { ...p, ...patch } : p)) }) : s;
}

export function setPaneScreen(s: FrameState, index: 0 | 1, screen: ScreenId): FrameState {
  return patchPane(s, index, { screen });
}

/** 사이드 바나 설정 버튼에서 연 화면 — 마지막으로 쓴 칸에 열린다. */
export function openScreen(s: FrameState, screen: ScreenId, chat?: string): FrameState {
  return patchPane(s, activeTab(s).active, chat === undefined ? { screen } : { screen, chat });
}

export function setRatio(s: FrameState, ratio: number): FrameState {
  return updateTab(s, { ratio });
}

const hasFeatures = (s: SideState) => s.parts.includes("features") || (s.split.on && s.split.parts.includes("features"));
/** 설정대로라면 기능 버튼이 어딘가에 있는가. */
const featuresPlaced = (b: Bars) => (b.featureBar === "bottom" ? b.bottom : [b.side1, b.side2].some((s) => s.show && hasFeatures(s)));

/** 기능 버튼이 어디에도 없게 만드는 변경은 받지 않는다(H6). */
export function canSetBars(bars: Bars, patch: Partial<Bars>): boolean {
  return !featuresPlaced(bars) || featuresPlaced({ ...bars, ...patch });
}

export function setBars(s: FrameState, patch: Partial<Bars>): FrameState {
  return canSetBars(s.bars, patch) ? { ...s, bars: { ...s.bars, ...patch } } : s;
}

/**
 * 기능 버튼을 하단 바에 보일 것인가. 고른 자리가 하단 바이거나, 버튼이 든 사이드 바가 지금 하나도 안 보일 때
 * (좁아서 숨은 사이드 바 2, 버튼이 없던 예전 배치) — 그때는 저장은 그대로 두고 여기에만 보인다.
 * 사이드 바 1은 좁아서 숨어도 버튼으로 열 수 있어 "보이는" 것으로 친다.
 */
export function featuresInBottom(bars: Bars, shown: Pick<Fit, "side1" | "side2">): boolean {
  if (bars.featureBar === "bottom") return true;
  return !((shown.side1 !== "off" && hasFeatures(bars.side1)) || (shown.side2 && hasFeatures(bars.side2)));
}

const inOrder = (parts: SideContent[]) => SIDE_CONTENTS.filter((c) => parts.includes(c));

/**
 * 반 나누기를 켜거나 끈 사이드 바. 켤 때 아래 칸이 아직 처음 값(또는 빈 칸)이고 이미 보이는 것과 겹치면,
 * 안 보이는 것을 넣고 없으면 위 칸의 마지막 것을 옮긴다. 사용자가 고른 아래 칸은 그대로 둔다.
 * 끌 때는 아래 칸에만 있던 것을 위 칸으로 되돌린다(사라지지 않게).
 */
export function splitSide(bars: Bars, id: SideId, on: boolean): SideState {
  const s = bars[id];
  const other = bars[id === "side1" ? "side2" : "side1"];
  const elsewhere: SideContent[] = [
    ...(other.show ? [...other.parts, ...(other.split.on ? other.split.parts : [])] : []),
    ...(bars.featureBar === "bottom" ? ["features" as const] : []),
  ];
  if (!on) {
    const back = s.split.on ? s.split.parts.filter((c) => !elsewhere.includes(c)) : [];
    return { ...s, parts: inOrder([...s.parts, ...back]), split: { ...s.split, on } };
  }
  const shown = [...s.parts, ...elsewhere];
  const lower = s.split.parts;
  const untouched = lower.length === 0 || lower.join() === defaultFrame().bars[id].split.parts.join();
  if (!untouched || (lower.length > 0 && !lower.some((c) => shown.includes(c)))) {
    // 아래 칸에 든 것은 위 칸에서 뺀다(같은 사이드 바에 두 번 보이지 않게). 위 칸이 비게 되면 그대로 둔다
    const rest = s.parts.filter((c) => !lower.includes(c));
    return { ...s, parts: rest.length ? rest : s.parts, split: { ...s.split, on } };
  }
  const free = SIDE_CONTENTS.filter((c) => !shown.includes(c));
  const movable = s.parts.filter((c) => c !== "features" || bars.featureBar !== "bottom");
  const next = free.length ? free : movable.length > 1 ? movable.slice(-1) : [];
  return { ...s, parts: s.parts.filter((c) => !next.includes(c)), split: { ...s.split, on, parts: next } };
}

// ───── 저장 ─────

/** 예전 형식의 내용 칸: nav = 기능 버튼 + 목록, people = 참여자. 계속 함께 써서 예전 읽기 규칙을 지킨다. */
const OLD_CONTENTS = ["nav", "people"] as const;
const oldContent = (parts: SideContent[]) => (parts.length === 1 && parts[0] === "people" ? "people" : "nav");

export function serializeFrame(s: FrameState): string {
  const side = (v: SideState) => ({ ...v, content: oldContent(v.parts) });
  return JSON.stringify({ v: VERSION, ...s, bars: { ...s.bars, side1: side(s.bars.side1), side2: side(s.bars.side2) } });
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function readPane(v: unknown): PaneState | null {
  if (!isObj(v) || !isId(v.id) || !oneOf(SCREENS, v.screen) || !(v.chat === null || typeof v.chat === "string")) return null;
  return { id: v.id, screen: v.screen, chat: v.chat };
}

function readTab(v: unknown): TabState | null {
  if (!isObj(v) || !isId(v.id) || !oneOf(["none", "row", "column"] as const, v.split) || !Array.isArray(v.panes)) return null;
  if (typeof v.ratio !== "number" || !(v.ratio > 0 && v.ratio < 1)) return null;
  const panes = v.panes.map(readPane);
  if (panes.some((p) => !p) || panes.length !== (v.split === "none" ? 1 : 2)) return null;
  if (v.active !== 0 && !(v.active === 1 && panes.length === 2)) return null;
  return { id: v.id, split: v.split, ratio: v.ratio, active: v.active, panes: panes as PaneState[] };
}

/** 내용 셋(parts)은 나중에 생긴 칸이라 없으면 예전 칸(content)에서 만든다. */
function readParts(parts: unknown, content: "nav" | "people"): SideContent[] | null {
  if (parts === undefined) return content === "nav" ? ["features", "lists"] : ["people"];
  return readList(parts);
}

function readList(parts: unknown): SideContent[] | null {
  if (!Array.isArray(parts) || !parts.every((p) => oneOf(SIDE_CONTENTS, p)) || new Set(parts).size !== parts.length) return null;
  return SIDE_CONTENTS.filter((c) => parts.includes(c));
}

/** 반 나누기는 나중에 생긴 값이라 없으면 기본값으로 읽는다(저장된 배치를 초기화하지 않는다). */
function readSideSplit(v: unknown, fallback: SideSplit): SideSplit | null {
  if (v === undefined) return fallback;
  if (!isObj(v) || typeof v.on !== "boolean") return null;
  if (typeof v.ratio !== "number" || !(v.ratio > 0 && v.ratio < 1)) return null;
  const parts = readList(v.parts);
  return parts && { on: v.on, parts, ratio: v.ratio };
}

function readSide(v: unknown, fallback: SideState): SideState | null {
  if (!isObj(v) || typeof v.show !== "boolean" || !oneOf(OLD_CONTENTS, v.content)) return null;
  if (typeof v.width !== "number" || !(v.width >= SIDE_MIN && v.width <= SIDE_MAX)) return null;
  const parts = readParts(v.parts, v.content);
  const split = readSideSplit(v.split, fallback.split);
  return parts && split && { show: v.show, width: v.width, parts, split };
}

/** 저장된 배치. 하나라도 깨졌거나 모르는 값이면 기본 배치. */
export function parseFrame(raw: string | null): FrameState {
  let j: unknown;
  try { j = JSON.parse(raw ?? "null"); } catch { return defaultFrame(); }
  if (!isObj(j) || j.v !== VERSION || !Array.isArray(j.tabs) || j.tabs.length === 0 || !isObj(j.bars)) return defaultFrame();
  const tabs = j.tabs.map(readTab);
  const fallback = defaultFrame().bars;
  const side1 = readSide(j.bars.side1, fallback.side1);
  const side2 = readSide(j.bars.side2, fallback.side2);
  const { sideTops, bottom, featureBar = "side" } = j.bars;
  if (!oneOf(FEATURE_BARS, featureBar)) return defaultFrame();
  if (tabs.some((t) => !t) || !side1 || !side2 || typeof sideTops !== "boolean" || typeof bottom !== "boolean") return defaultFrame();
  const ok = tabs as TabState[];
  const ids = [...ok.map((t) => t.id), ...ok.flatMap((t) => t.panes.map((p) => p.id))];
  if (new Set(ids).size !== ids.length || !ok.some((t) => t.id === j.activeTab)) return defaultFrame();
  return {
    tabs: ok,
    activeTab: j.activeTab as number,
    nextId: Math.max(isId(j.nextId) ? j.nextId : 0, Math.max(...ids) + 1),
    bars: { side1, side2, sideTops, bottom, featureBar },
  };
}
