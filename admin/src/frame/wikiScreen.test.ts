// Wiki 화면 안의 버튼이 실패하는 길. Electron 창 없이, 화면이 쓰는 만큼만 흉내 낸 DOM 위에서 진짜 화면 코드를 돌린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setLang } from "../renderer/lang.js";
import { createWikiScreen } from "./wikiScreen.js";
import { Element, Node } from "../../../hub/testDom.js";

Object.assign(globalThis, {
  document: { createElement: (tag: string) => new Element(tag), createTextNode: (s: string) => new Node(s) },
  Option: class extends Element { constructor(text: string, value: string) { super("option"); this.data = text; this.value = value; } },
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const FAIL = "Hub가 꺼졌습니다";

/** answer(read, args)로 답하는 화면. down.on이면 모든 읽기가 실패한다. */
async function open(answer: (read: string, args: any) => unknown) {
  setLang("ko");
  const down = { on: false };
  let held: Promise<void> | null = null, heldMatch: (args: any) => boolean = () => false;
  /** 다음에 오는 그런 읽기의 답을 붙든다. fail()로 끊는다. */
  const hold = (match: (args: any) => boolean) => {
    let fail!: () => void;
    held = new Promise<void>((_ok, no) => { fail = () => no(new Error(FAIL)); });
    heldMatch = match;
    return { fail: async () => { fail(); await settle(); } };
  };
  (globalThis as any).window = { admin: {
    wiki: async (read: string, args: any) => {
      if (held && heldMatch(args)) { const wait = held; held = null; await wait; }
      return down.on ? { ok: false, error: FAIL } : { ok: true, data: answer(read, args) };
    },
  } };
  const screen = createWikiScreen({ hub: () => ({ snapshot: { config: { wiki: true } } }) } as any);
  const root = screen.root as unknown as Element;
  screen.update({} as any);
  await settle();
  const buttons = () => root.all((e) => e.tagName === "button");
  const button = (text: string) => buttons().find((b) => b.textContent.startsWith(text));
  const click = async (text: string) => { const b = button(text); assert.ok(b, `버튼 없음: ${text}`); b.fire("click"); await settle(); return b; };
  const notes = () => root.all((e) => e.className === "note" && !e.hidden).map((e) => e.textContent);
  return { root, down, button, click, notes, hold };
}

const space = { uuid: "s1", title: "연장", summary: "", axes: [{ name: "분야", values: [{ name: "UI" }, { name: "저장" }] }, { name: "판", values: [{ name: "v1" }] }], items: 1, contents: 1, confirmed: 0, links: 0 };
const item = (uuid: string, title: string) => ({ uuid, title, summary: "", place: [], contents: 1, confirmed: 0 });
const part = (uuid: string, rev = 1) => ({ uuid, title: `글${uuid}`, body: `본문${uuid}`, byName: "A", at: 0, rev });

/** 지식집 목록 → 지식집(표) 화면의 답. */
function spaceAnswers(read: string, args: any): unknown {
  if (read === "read") return { parts: [{ ...part("p"), body: "약속 본문" }], rest: [] };
  if (!args.uuid) return { spaces: [space], problems: 0 };
  if (args.group) {
    const g = { items: 1, contents: 1, confirmed: 0, links: 0 };
    return { total: 1, groups: [{ ...g, place: args.group.map((axis: number) => ({ axis, value: 0 })) }] };
  }
  if (!args.where) return { ...space, promise: [{ uuid: "p", title: "적는 법" }], problems: 0 };
  const offset = args.offset ?? 0;
  return { total: 2, items: [item(`i${offset}`, `요소${offset}`)], links: [], linksMore: 0 };
}

async function openSpace() {
  const s = await open(spaceAnswers);
  await s.click("연장");
  return s;
}
const cellButton = (s: Awaited<ReturnType<typeof open>>) => s.root.all((e) => e.tagName === "td")[0].childNodes[0] as Element;
const selects = (s: Awaited<ReturnType<typeof open>>) => s.root.all((e) => e.tagName === "select");

test("글 '더 보기'가 실패하면 버튼과 남은 글이 그대로 있고 실패가 보인다. 다시 누르면 나온다", async () => {
  const ids = Array.from({ length: 25 }, (_, i) => String(i));
  const s = await open((read, args) => {
    if (read === "read") return { parts: args.ids.map((x: string) => part(x)), rest: [] };
    if (read === "search") return { total: 1, hits: [{ uuid: "0", title: "글0", snippet: "", space: "지식집", confirmed: null, in: { uuid: "i1", title: "요소", place: [], space: false } }] };
    if (args.uuid) return { uuid: "i1", title: "요소", summary: "", place: [], space: { uuid: "s1", title: "지식집" }, contents: ids.map((uuid) => ({ uuid })), links: [], near: [] };
    return { spaces: [], problems: 0 };
  });
  const input = s.root.all((e) => e.tagName === "input")[0];
  input.value = "글";
  s.root.all((e) => e.tagName === "form")[0].fire("submit");
  await settle();
  await s.click("글0");
  const articles = () => s.root.all((e) => e.tagName === "article").length;
  assert.equal(articles(), 20);

  s.down.on = true;
  await s.click("외 5");
  assert.equal(articles(), 20);
  assert.ok(s.button("외 5"), "버튼이 남는다");
  assert.equal(s.button("외 5")!.disabled, false);
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);

  s.down.on = false;
  await s.click("외 5");
  assert.equal(articles(), 25);
  assert.equal(s.button("외 5"), undefined);
  assert.deepEqual(s.notes(), []);
});

test("약속 글 펼치기가 실패하면 실패가 보이고, 다시 누를 수 있다", async () => {
  const s = await openSpace();
  s.down.on = true;
  await s.click("적는 법");
  await s.click("적는 법");
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`], "안내는 하나만");
  s.down.on = false;
  await s.click("적는 법");
  assert.match(s.root.textContent, /약속 본문/);
  assert.deepEqual(s.notes(), []);
});

test("고치기 전 글 보기가 실패하면 실패가 보이고 버튼이 남는다", async () => {
  const s = await open((read, args) => {
    if (read === "read") return { parts: [part("c", 2)], rest: [] };
    if (read === "search") return { total: 1, hits: [{ uuid: "c", title: "글c", snippet: "", space: "지식집", confirmed: null, in: { uuid: "i1", title: "요소", place: [], space: false } }] };
    if (args.uuid) return { uuid: "i1", title: "요소", summary: "", place: [], space: { uuid: "s1", title: "지식집" }, contents: [{ uuid: "c" }], links: [], near: [] };
    return { spaces: [], problems: 0 };
  });
  s.root.all((e) => e.tagName === "input")[0].value = "글";
  s.root.all((e) => e.tagName === "form")[0].fire("submit");
  await settle();
  await s.click("글c");
  s.down.on = true;
  await s.click("고치기 전 글 보기");
  assert.ok(s.button("고치기 전 글 보기"));
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);
});

test("표의 칸을 고르다 실패하면 고른 표시도 그대로고 실패가 보인다", async () => {
  const s = await openSpace();
  s.down.on = true;
  cellButton(s).fire("click");
  await settle();
  assert.equal(cellButton(s).attrs["aria-pressed"], "false");
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);
  s.down.on = false;
  cellButton(s).fire("click");
  await settle();
  assert.equal(cellButton(s).attrs["aria-pressed"], "true");
  assert.match(s.root.textContent, /요소0/);
  assert.deepEqual(s.notes(), []);
});

test("고른 칸의 요소 '더 보기'가 실패하면 버튼이 남고 실패가 보인다", async () => {
  const s = await openSpace();
  cellButton(s).fire("click");
  await settle();
  s.down.on = true;
  await s.click("외 1");
  assert.ok(s.button("외 1"));
  assert.equal(s.button("외 1")!.disabled, false);
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);
  s.down.on = false;
  await s.click("외 1");
  assert.match(s.root.textContent, /요소1/);
  assert.deepEqual(s.notes(), []);
});

test("표의 축을 바꾸다 실패하면 선택 상자가 화면과 같은 값으로 돌아오고 실패가 보인다", async () => {
  const s = await openSpace();
  const row = () => selects(s)[1]; // 0 = 나누는 기준, 1 = 세로, 2 = 가로
  const before = row().value;
  s.down.on = true;
  const sel = row();
  sel.value = "1";
  sel.fire("change");
  await settle();
  assert.equal(row().value, before);
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);
  // 실패한 고르기는 남지 않는다: 다른 것을 눌러도 화면에 보이던 축 그대로다
  s.down.on = false;
  cellButton(s).fire("click");
  await settle();
  assert.equal(row().value, before);
});

test("숫자 줄 고르기가 실패하면 눌림 표시가 그대로고 실패가 보인다", async () => {
  const s = await openSpace();
  const num = () => s.root.all((e) => e.className === "num")[0];
  s.down.on = true;
  num().fire("click");
  await settle();
  assert.equal(num().attrs["aria-pressed"], "false");
  assert.deepEqual(s.notes(), [`불러오지 못했습니다: ${FAIL}`]);
  s.down.on = false;
  num().fire("click");
  await settle();
  assert.equal(num().attrs["aria-pressed"], "true");
});

test("찾기 칸은 Hub와 같은 1000자까지만 받는다", async () => {
  const s = await open(() => ({ spaces: [], problems: 0 }));
  assert.equal((s.root.all((e) => e.tagName === "input")[0] as any).maxLength, 1000);
});

test("떠난 화면의 늦은 실패는 다시 연 화면의 선택을 되돌리지 않는다", async () => {
  const s = await openSpace();
  const nums = () => s.root.all((e) => e.className === "num");
  const held = s.hold((a) => !!a.group);
  nums()[0]!.fire("click");
  await settle();
  await s.click("지식집");
  await s.click("연장");
  assert.equal(nums()[0]!.attrs["aria-pressed"], "true");
  await held.fail();
  cellButton(s).fire("click");
  await settle();
  assert.equal(nums()[0]!.attrs["aria-pressed"], "true");
});

test("약속 글이 그 사이 지워졌으면 한국어로 알린다", async () => {
  const s = await open((read, args) => (read === "read" ? { parts: [], missing: ["p"], rest: [] } : spaceAnswers(read, args)));
  await s.click("연장");
  await s.click("적는 법");
  assert.deepEqual(s.notes(), ["불러오지 못했습니다: 그 사이 지워진 글입니다. 새로고침해 주세요."]);
});
