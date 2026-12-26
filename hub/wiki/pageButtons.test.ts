// 브라우저 뷰어의 Wiki에서 화면 안의 버튼이 실패하는 길. 브라우저 없이, 흉내 낸 DOM 위에서 뷰어가 내보내는 진짜 스크립트를 돌린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { Element, Node } from "../testDom.js";
import { renderViewerHtml } from "../viewer.js";

const script = /<script>([\s\S]*)<\/script>/.exec(renderViewerHtml("ko", true))![1]!;
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
const FAIL = "Hub가 꺼졌습니다";

/** answer(op, args)로 답하는 뷰어. down.on이면 모든 Wiki 읽기가 실패하고, down.status로 답 코드를 고른다. */
async function open(answer: (op: string, args: any) => unknown) {
  const down = { on: false, status: 500, broken: "" as "" | "fetch" | "json" };
  const ids = new Map<string, Element>();
  const holds: { match: (args: any) => boolean; wait: Promise<void> }[] = [];
  const asked: any[] = [];
  /** 다음에 오는 그런 읽기의 답을 붙든다. release()로 보내고 fail()로 끊는다. */
  const hold = (match: (args: any) => boolean) => {
    let release!: () => void, fail!: () => void;
    const wait = new Promise<void>((ok, no) => { release = ok; fail = () => no(new Error("cut")); });
    holds.push({ match, wait });
    return { release: async () => { release(); await settle(); }, fail: async () => { fail(); await settle(); } };
  };
  const byId = (id: string) => ids.get(id) ?? ids.set(id, new Element("div")).get(id)!;
  const location = { hash: "#w" };
  const onWindow: Record<string, () => void> = {};
  vm.runInNewContext(script, {
    document: { getElementById: byId, createElement: (tag: string) => new Element(tag), createTextNode: (s: string) => new Node(s), body: {} },
    location, history: { replaceState: () => {} },
    window: { addEventListener: (type: string, fn: () => void) => { onWindow[type] = fn; }, scrollTo: () => {} },
    sessionStorage: { getItem: () => "s", setItem: () => {}, removeItem: () => {} },
    EventSource: class { addEventListener() {} close() {} }, setInterval: () => 0, clearInterval: () => {},
    fetch: async (u: string) => {
      const q = new URL(u, "http://x");
      if (q.pathname !== "/wiki") return { status: 200, ok: true, json: async () => [] };
      if (down.on && down.broken === "fetch") throw new TypeError("Failed to fetch");
      if (down.on && down.broken === "json") return { status: 503, ok: false, json: async () => { throw new SyntaxError("Unexpected token"); } };
      if (down.on) return { status: down.status, ok: false, json: async () => ({ error: FAIL }) };
      const op = q.searchParams.get("op")!, args = JSON.parse(q.searchParams.get("q")!);
      asked.push(args);
      const at = holds.findIndex((h) => h.match(args));
      const held = at < 0 ? null : holds.splice(at, 1)[0]!.wait;
      return { status: 200, ok: true, json: async () => { await held; return answer(op, args); } };
    },
  });
  await settle();
  const root = byId("wiki");
  const buttons = () => root.all((e) => e.tagName === "button");
  const button = (text: string) => buttons().find((b) => b.textContent.startsWith(text));
  const click = async (text: string) => { const b = button(text); assert.ok(b, `버튼 없음: ${text}`); b.fire("click"); await settle(); return b; };
  const notes = () => root.all((e) => e.className === "note" && !e.hidden).map((e) => e.textContent);
  const visit = async (hash: string) => { location.hash = hash; onWindow["hashchange"]!(); await settle(); };
  return { root, down, button, click, notes, visit, hold, asked, auth: byId("auth") };
}

const space = { uuid: "s1", title: "연장", summary: "", axes: [{ name: "분야", values: [{ name: "UI" }, { name: "저장" }] }, { name: "판", values: [{ name: "v1" }] }], items: 1, contents: 1, confirmed: 0, links: 0 };
const item = (uuid: string, title: string) => ({ uuid, title, summary: "", place: [], contents: 1, confirmed: 0 });
const part = (uuid: string, rev = 1) => ({ uuid, title: `글${uuid}`, body: `본문${uuid}`, byName: "A", at: 0, rev });

function spaceAnswers(op: string, args: any): unknown {
  if (op === "read") return { parts: [{ ...part("p"), body: "약속 본문" }], rest: [] };
  if (!args.uuid) return { spaces: [space], problems: 0 };
  if (args.group) return { total: 1, groups: [{ items: 1, contents: 1, confirmed: 0, links: 0, place: args.group.map((axis: number) => ({ axis, value: 0 })) }] };
  if (!args.where) return { ...space, promise: [{ uuid: "p", title: "적는 법" }], problems: 0 };
  const offset = args.offset ?? 0;
  return { total: 2, items: [item(`i${offset}`, `요소${offset}`)], links: [], linksMore: 0 };
}
type Viewer = Awaited<ReturnType<typeof open>>;
async function openSpace() {
  const s = await open(spaceAnswers);
  await s.visit("#w/s/s1");
  return s;
}
const cellButton = (s: Viewer) => s.root.all((e) => e.tagName === "td")[0]!.childNodes[0] as Element;
const selects = (s: Viewer) => s.root.all((e) => e.tagName === "select");
const noted = [`불러오지 못했습니다: ${FAIL}`];

test("뷰어: 글 '더 보기'가 실패하면 버튼과 남은 글이 그대로 있고 실패가 보인다. 다시 누르면 나온다", async () => {
  const ids = Array.from({ length: 25 }, (_, i) => String(i));
  const s = await open((op, args) => {
    if (op === "read") return { parts: args.ids.map((x: string) => part(x)), rest: [] };
    if (args.uuid) return { uuid: "i1", title: "요소", summary: "", place: [], space: { uuid: "s1", title: "지식집" }, contents: ids.map((uuid) => ({ uuid })), links: [], near: [] };
    return { spaces: [], problems: 0 };
  });
  await s.visit("#w/i/i1");
  const articles = () => s.root.all((e) => e.tagName === "article").length;
  assert.equal(articles(), 20);
  s.down.on = true;
  await s.click("외 5");
  assert.equal(articles(), 20);
  assert.equal(s.button("외 5")!.disabled, false);
  assert.deepEqual(s.notes(), noted);
  s.down.on = false;
  await s.click("외 5");
  assert.equal(articles(), 25);
  assert.equal(s.button("외 5"), undefined);
  assert.deepEqual(s.notes(), []);
});

test("뷰어: 약속 글과 고치기 전 글 보기가 실패하면 실패가 보이고 버튼이 남는다", async () => {
  const s = await openSpace();
  s.down.on = true;
  await s.click("적는 법");
  await s.click("적는 법");
  assert.deepEqual(s.notes(), noted, "안내는 하나만");
  s.down.on = false;
  await s.click("적는 법");
  assert.match(s.root.textContent, /약속 본문/);
  assert.deepEqual(s.notes(), []);

  const h = await open((op, args) => {
    if (op === "read") return { parts: [part("c", 2)], rest: [] };
    if (args.uuid) return { uuid: "i1", title: "요소", summary: "", place: [], space: { uuid: "s1", title: "지식집" }, contents: [{ uuid: "c" }], links: [], near: [] };
    return { spaces: [], problems: 0 };
  });
  await h.visit("#w/i/i1");
  h.down.on = true;
  await h.click("고치기 전 글 보기");
  assert.ok(h.button("고치기 전 글 보기"));
  assert.deepEqual(h.notes(), noted);
});

test("뷰어: 표의 칸·숫자 줄·축 고르기가 실패하면 화면과 고른 값이 그대로고 실패가 보인다", async () => {
  const s = await openSpace();
  const num = () => s.root.all((e) => e.className === "num")[0]!;
  const row = () => selects(s)[1]!; // 0 = 나누는 기준, 1 = 세로, 2 = 가로
  const before = row().value;
  s.down.on = true;
  for (const fail of [() => cellButton(s).fire("click"), () => num().fire("click"), () => { row().value = "1"; row().fire("change"); }]) {
    fail();
    await settle();
    assert.equal(cellButton(s).attrs["aria-pressed"], "false");
    assert.equal(num().attrs["aria-pressed"], "false");
    assert.equal(row().value, before);
    assert.ok(s.notes().length >= 1 && s.notes().every((n) => n === noted[0]));
  }
  s.down.on = false;
  cellButton(s).fire("click");
  await settle();
  assert.equal(cellButton(s).attrs["aria-pressed"], "true");
  assert.equal(row().value, before, "실패한 고르기는 남지 않는다");
  assert.match(s.root.textContent, /요소0/);
});

test("뷰어: 고른 칸의 요소 '더 보기'가 실패하면 버튼이 남고 실패가 보인다", async () => {
  const s = await openSpace();
  cellButton(s).fire("click");
  await settle();
  s.down.on = true;
  await s.click("외 1");
  assert.equal(s.button("외 1")!.disabled, false);
  assert.deepEqual(s.notes(), noted);
  s.down.on = false;
  await s.click("외 1");
  assert.match(s.root.textContent, /요소1/);
  assert.deepEqual(s.notes(), []);
});

test("뷰어: 버튼을 눌렀는데 세션이 없어졌으면 누른 곳에도 여는 법을 알린다", async () => {
  const s = await openSpace();
  s.auth.textContent = "다시 여세요";
  s.down.on = true;
  s.down.status = 401;
  await s.click("적는 법");
  assert.deepEqual(s.notes(), ["다시 여세요"]);
});

test("뷰어: 연결 자체가 안 되거나 답을 못 읽으면 브라우저의 영어 문장이 아니라 읽기 안내", async () => {
  for (const how of ["fetch", "json"] as const) {
    const s = await openSpace();
    s.down.on = true;
    s.down.broken = how;
    await s.click("적는 법");
    assert.deepEqual(s.notes(), ["불러오지 못했습니다: Hub에서 답을 받지 못했습니다. 새로고침해 주세요."], how);
  }
});

test("뷰어: 찾기 칸은 Hub와 같은 1000자까지만 받는다", async () => {
  const s = await open(() => ({ spaces: [], problems: 0 }));
  assert.equal((s.root.all((e) => e.tagName === "input")[0] as any).maxLength, 1000);
});

const nums = (s: Viewer) => s.root.all((e) => e.className === "num");
const pressed = (s: Viewer) => nums(s).map((e) => e.attrs["aria-pressed"]);
const press = async (e: Element) => { e.fire("click"); await settle(); };
const grouped = (args: any) => !!args.group;

test("뷰어: 읽는 동안에는 버튼이 다시 눌리지 않는다", async () => {
  const s = await openSpace();
  const held = s.hold((a) => !!a.ids);
  const b = await s.click("적는 법");
  assert.equal(b!.disabled, true);
  await held.release();
  assert.match(s.root.textContent, /약속 본문/);
});

test("뷰어: 뒤에 고른 것이 그려진 뒤 앞의 답이 늦게 와도 덮지 않는다", async () => {
  const s = await openSpace();
  const held = s.hold((a) => !!a.where && !a.group); // 칸의 요소 목록
  await press(cellButton(s));
  await press(nums(s)[1]!); // 칸 고르기가 풀린다
  await held.release();
  assert.deepEqual(pressed(s), ["false", "true"]);
  assert.doesNotMatch(s.root.textContent, /요소0/);
});

test("뷰어: 뒤에 고른 것을 읽는 동안 앞의 고르기가 실패해도 뒤의 선택은 남고 안내가 없다", async () => {
  const s = await openSpace();
  const first = s.hold(grouped);
  await press(nums(s)[0]!);
  const second = s.hold(grouped);
  await press(nums(s)[1]!);
  await first.fail();
  assert.deepEqual(s.notes(), []);
  await second.release();
  assert.deepEqual(pressed(s), ["false", "true"]);
});

test("뷰어: 떠난 화면의 늦은 실패는 다시 연 화면의 선택을 되돌리지 않는다", async () => {
  const s = await openSpace();
  const held = s.hold(grouped);
  await press(nums(s)[0]!);
  await s.visit("#w");
  await s.visit("#w/s/s1");
  assert.deepEqual(pressed(s), ["true", "false"]);
  await held.fail();
  await press(cellButton(s));
  assert.deepEqual(pressed(s), ["true", "false"]);
});

test("뷰어: 성공한 고르기 뒤의 실패는 그 성공한 상태로 돌아간다", async () => {
  const s = await openSpace();
  await press(nums(s)[0]!);
  s.down.on = true;
  await press(cellButton(s));
  s.down.on = false;
  await press(cellButton(s));
  assert.deepEqual(pressed(s), ["true", "false"]);
});

test("뷰어: 다시 그린 뒤에는 버려진 선택 상자를 더 손대지 않는다", async () => {
  const s = await openSpace();
  const old = selects(s)[1]!;
  await press(nums(s)[0]!);
  old.value = "버려짐";
  s.down.on = true;
  await press(cellButton(s));
  assert.equal(old.value, "버려짐");
});

test("뷰어: 표의 칸을 고르면 세로와 가로 값을 함께 묻는다", async () => {
  const s = await openSpace();
  await press(cellButton(s));
  assert.deepEqual(s.asked.filter((a) => a.where && !a.group).at(-1).where, { 0: [0], 1: [0] });
});

test("뷰어: 약속 글이 그 사이 지워졌으면 한국어로 알린다", async () => {
  const s = await open((op, args) => (op === "read" ? { parts: [], missing: ["p"], rest: [] } : spaceAnswers(op, args)));
  await s.visit("#w/s/s1");
  await s.click("적는 법");
  assert.deepEqual(s.notes(), ["불러오지 못했습니다: 그 사이 지워진 글입니다. 새로고침해 주세요."]);
});
