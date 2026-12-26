// 새 UI의 확인 창·휴지통 버튼·설정 화면. Electron 창 없이, 흉내 낸 DOM 위에서 진짜 화면 코드를 돌린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setLang } from "../renderer/lang.js";
import { createScreen, type ScreenContext } from "./screens.js";
import { canSetBars, defaultFrame, splitSide, type Bars } from "./model.js";
import { Element, Node } from "../../../hub/testDom.js";

const body = new Element("body");
Object.assign(globalThis, {
  document: { body, activeElement: null, hidden: false, createElement: (tag: string) => new Element(tag), createTextNode: (s: string) => new Node(s) },
  Option: class extends Element { constructor(text: string, value: string) { super("option"); this.data = text; this.value = value; } },
});

const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
const dialogs = () => body.all((e) => e.tagName === "dialog");
/** 열린 확인 창에서 취소(false) 또는 확인(true)을 누른다. 확인 창이 없으면 실패. */
async function answer(ok: boolean): Promise<void> {
  const d = dialogs();
  assert.equal(d.length, 1, "확인 창이 하나 떠 있어야 한다");
  const [cancel, yes] = d[0]!.all((e) => e.tagName === "button");
  (ok ? yes! : cancel!).fire("click");
  await settle();
}

/** window.admin의 호출을 적는다. answers에 없는 것은 성공으로 답한다. */
function admin(answers: Record<string, (...args: any[]) => unknown> = {}): string[] {
  setLang("ko");
  body.replaceChildren();
  const calls: string[] = [];
  (globalThis as any).window = { admin: new Proxy({}, { get: (_t, name: string) => async (...args: unknown[]) => {
    calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
    return answers[name]?.(...args) ?? { ok: true, data: {} };
  } }) };
  return calls;
}

function context(over: { snapshot?: unknown; bars?: Bars } = {}) {
  const seen = { bars: over.bars ?? defaultFrame().bars, reset: 0, patches: [] as Partial<Bars>[] };
  const ctx: ScreenContext = {
    hub: () => ({ state: "on", detail: "", snapshot: (over.snapshot ?? null) as any, conn: null }),
    bars: () => seen.bars,
    autoHidden: () => false,
    setBars: (patch) => { seen.patches.push(patch); },
    resetLayout: () => { seen.reset++; },
    setLanguage: async () => null,
    refresh: async () => {},
  };
  return { ctx, seen };
}
const pane = (chat: string | null = null) => ({ id: 1, screen: "chat" as const, chat });
const root = (s: { root: HTMLElement }) => s.root as unknown as Element;
const withClass = (at: Element, name: string) => at.all((e) => e.className.split(" ").includes(name));

test("글 지우기: 확인 창에서 취소하면 지우지 않고, 확인하면 그 글을 지운다", async () => {
  const msg = { seq: 7, from: "me", fromName: "나", human: true, text: "지울 글", ts: 0 };
  const calls = admin({ read: () => ({ ok: true, data: { messages: [msg], more: false } }) });
  const screen = createScreen("chat", context().ctx);
  screen.update(pane("l:c1"));
  await settle();
  const del = () => withClass(root(screen), "msg-actions")[0]!.all((e) => e.tagName === "button")[1]!;
  const deleted = () => calls.filter((c) => c.startsWith("deleteMessage"));
  del().fire("click");
  await settle();
  await answer(false);
  assert.deepEqual(deleted(), []);
  del().fire("click");
  await settle();
  await answer(true);
  assert.deepEqual(deleted(), ['deleteMessage("c1",7)']);
});

const trashed = { id: "t1", kind: "channel", name: "옛 채널", deletedAt: 1, deletedBy: "admin", bytes: 1, fileCount: 1, intact: true, restorable: true };
function trash(answers: Record<string, (...args: any[]) => unknown> = {}) {
  const calls = admin(answers);
  const screen = createScreen("trash", context({ snapshot: { trash: [trashed] } }).ctx);
  screen.update(pane());
  const button = () => withClass(root(screen), "trash-restore")[0]!;
  const restores = () => calls.filter((c) => c.startsWith("restoreTrash"));
  return { screen, button, restores };
}
const conflict = { ok: false, code: "name_conflict", error: "", conflicts: [{ kind: "channel", name: "옛 채널", to: "옛 채널-2" }] };

test("되살리기: 확인 창에서 취소하면 되살리지 않고 버튼도 그대로다", async () => {
  const s = trash();
  s.button().fire("click");
  await settle();
  await answer(false);
  assert.deepEqual(s.restores(), []);
  assert.equal(s.button().disabled, false);
});

test("되살리기: 이름 충돌 확인에서 취소하면 더 부르지 않고, 버튼을 다시 누를 수 있다", async () => {
  const s = trash({ restoreTrash: () => conflict });
  s.button().fire("click");
  await settle();
  await answer(true);
  await answer(false);
  s.screen.update(pane());
  assert.deepEqual(s.restores(), ['restoreTrash("t1",false)']);
  assert.equal(s.button().disabled, false);
});

test("되살리기: 이름 충돌을 확인하면 이름을 바꿔 되살린다", async () => {
  const s = trash({ restoreTrash: (_id, rename) => (rename ? { ok: true, data: { renamed: [], dmsRestored: 0 } } : conflict) });
  s.button().fire("click");
  await settle();
  await answer(true);
  await answer(true);
  assert.deepEqual(s.restores(), ['restoreTrash("t1",false)', 'restoreTrash("t1",true)']);
});

test("되살리기: Hub가 오류로 답하면 알리고 버튼을 다시 누를 수 있다", async () => {
  const s = trash({ restoreTrash: () => ({ ok: false, error: "안 됨" }) });
  s.button().fire("click");
  await settle();
  await answer(true);
  s.screen.update(pane());
  assert.match(withClass(root(s.screen), "trash-msg")[0]!.textContent, /안 됨/);
  assert.equal(s.button().disabled, false);
});

function settings(bars?: Bars) {
  admin();
  const c = context({ ...(bars ? { bars } : {}) });
  const screen = createScreen("settings", c.ctx);
  screen.update(pane());
  const key = (k: string) => root(screen).all((e) => e.dataset["key"] === k)[0]!;
  return { ...c, screen, key };
}

test("'기본 배치로': 확인 창에서 취소하면 그대로고, 확인하면 되돌린다", async () => {
  const s = settings();
  const reset = () => root(s.screen).all((e) => e.tagName === "button" && e.textContent === "기본 배치로")[0]!;
  reset().fire("click");
  await answer(false);
  assert.equal(s.seen.reset, 0);
  reset().fire("click");
  await answer(true);
  assert.equal(s.seen.reset, 1);
});

test("설정: 끄면 기능 버튼이 사라지는 항목은 끌 수 없다", () => {
  const d = defaultFrame().bars;
  const only: Bars = {
    ...d, featureBar: "side",
    side1: { ...d.side1, show: true, parts: ["features"], split: { ...d.side1.split, on: false } },
    side2: { ...d.side2, parts: ["people"], split: { ...d.side2.split, on: false } },
  };
  assert.equal(canSetBars(only, { side1: { ...only.side1, parts: [] } }), false);
  const s = settings(only);
  assert.equal(s.key("side1-features").disabled, true);
  assert.equal(s.key("side1-lists").disabled, false);
  assert.equal(s.key("side2-people").disabled, false);
});

test("설정: 사이드 바 반 나누기는 겹치지 않게 나눈 값(splitSide)을 넘긴다", () => {
  const s = settings();
  const split = s.key("side1-split");
  split.checked = true;
  split.fire("change");
  const want = splitSide(defaultFrame().bars, "side1", true);
  assert.notDeepEqual(want.parts, defaultFrame().bars.side1.parts, "이 배치는 나눌 때 위 칸이 바뀌어야 시험이 뜻이 있다");
  assert.deepEqual(s.seen.patches, [{ side1: want }]);
});
