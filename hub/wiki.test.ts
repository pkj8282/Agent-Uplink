// Wiki 명령(v3.3) — 소켓으로 Hub에 요청하는 시험.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, startHubPair, TestClient, tempDir } from "./testing.js";

async function login(port: number, uuid: string, area?: "connection") {
  const c = new TestClient(port);
  await c.ready();
  const r = await c.req("login", { uuid, name: uuid, ...(area ? { area } : {}) });
  assert.equal(r.ok, true, r.code);
  return c;
}
async function hub(opts: { dataDir?: string; on?: boolean } = {}) {
  const t = await startTestHub(opts.dataDir ? { dataDir: opts.dataDir } : {});
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const ac = new TestClient(t.port); await ac.ready();
  const adm = (op: string, p: object = {}) => ac.req(op, { token, ...p }) as Promise<any>;
  if (opts.on !== false) assert.equal((await adm("admin_set_config", { patch: { wiki: true } })).ok, true);
  return { t, adm, stop: () => { ac.close(); t.hub.stop(); } };
}
const w = async (c: TestClient, op: string, p: object = {}) => { const r = await c.req(op, p) as any; assert.equal(r.ok, true, `${op}: ${r.code} ${r.error}`); return r.wiki; };
const fails = async (c: TestClient, code: string, op: string, p: object = {}) => { const r = await c.req(op, p) as any; assert.equal(r.ok, false, `${op} 통과함`); assert.equal(r.code, code, r.error); return r; };

const SPACE = {
  title: "게임 개발 지식집", summary: "문제와 해결법",
  axes: [{ name: "분야", note: "문제가 보이는 곳", values: ["UI", { name: "전투", note: "캐릭터끼리 싸우는 것" }, "저장"] }, { name: "종류", values: ["버그", "방법"] }],
  promiseTitle: "쓰는 약속", promiseBody: "헷갈리면 고친 코드가 있는 쪽에",
};
const add = (space: string, at: unknown[], title: string, body = "본문", more: object = {}) => ({ space, at, title, body, itemTitle: at.join(" "), itemSummary: "", ...more });

async function filled() {
  const h = await hub();
  const a = await login(h.t.port, "a"), b = await login(h.t.port, "b");
  const space = (await w(a, "wiki_space", SPACE)).uuid as string;
  for (const x of [add(space, ["전투", "버그"], "칼이 안 맞음", "서버에서 검사", { confirmed: "10번 해 봄" }), add(space, ["전투", "버그"], "체력이 안 줄어듦"), add(space, ["UI", "버그"], "버튼이 안 눌림"), add(space, ["저장", "방법"], "자동 저장")]) await w(a, "wiki_add", x);
  return { ...h, a, b, space };
}

test("꺼져 있으면 모든 명령을 거절하고 폴더도 안 만든다", async () => {
  const h = await hub({ on: false });
  try {
    const a = await login(h.t.port, "a");
    for (const op of ["wiki_explore", "wiki_search", "wiki_read", "wiki_add", "wiki_edit", "wiki_space", "wiki_delete"]) await fails(a, "wiki_disabled", op);
    assert.equal(fs.existsSync(path.join(h.t.dataDir, "wiki")), false);
    assert.equal((await h.adm("admin_set_config", { patch: { wiki: "yes" } })).code, "config_wiki_invalid");
    a.close();
  } finally { h.stop(); }
});

test("둘러보기: 아공간 목록 → 요소 목록 → 글 목록과 이웃", async () => {
  const h = await filled();
  try {
    const top = await w(h.b, "wiki_explore");
    assert.deepEqual(top.spaces.map((s: any) => [s.title, s.summary, s.uuid, s.items, s.contents, s.confirmed]), [[SPACE.title, SPACE.summary, h.space, 3, 4, 1]]);
    const s = await w(h.b, "wiki_explore", { uuid: h.space });
    assert.equal(s.promise[0].body, SPACE.promiseBody, "약속이 본문까지 맨 먼저");
    assert.deepEqual(s.items.map((i: any) => [i.title, i.contents, i.confirmed, i.place.map((p: any) => p.label)]), [["UI 버그", 1, 0, ["UI", "버그"]], ["전투 버그", 2, 1, ["전투", "버그"]], ["저장 방법", 1, 0, ["저장", "방법"]]]);
    const i = await w(h.b, "wiki_explore", { uuid: s.items[1].uuid });
    assert.deepEqual(i.contents.map((c: any) => [c.title, c.confirmed, c.body]), [["칼이 안 맞음", true, undefined], ["체력이 안 줄어듦", false, undefined]], "목록에는 본문이 없다");
    assert.deepEqual(i.near.map((n: any) => [n.name, n.items.map((x: any) => x.title), n.empty.map((e: any) => e.label)]), [["분야", ["UI 버그"], ["저장"]], ["종류", [], ["방법"]]]);
    await fails(h.b, "wiki_not_found", "wiki_explore", { uuid: "없는것" });
  } finally { h.stop(); }
});

test("슬라이스·다이스·롤업: 이름이나 번호로 고르고, 모아 본 숫자가 맞는다", async () => {
  const h = await filled();
  try {
    const q = (p: object) => w(h.b, "wiki_explore", { uuid: h.space, ...p });
    assert.deepEqual((await q({ where: { 분야: "전투" } })).items.map((i: any) => i.title), ["전투 버그"]);
    assert.deepEqual((await q({ where: { 분야: ["전투", "UI"], 종류: [0] } })).items.map((i: any) => i.title), ["UI 버그", "전투 버그"]);
    assert.deepEqual((await q({ where: { "0": 2 } })).items.map((i: any) => i.title), ["저장 방법"]);
    const g = (await q({ group: ["종류"] })).groups;
    assert.deepEqual(g.map((x: any) => [x.place[0].label, x.items, x.contents, x.confirmed]), [["버그", 2, 3, 1], ["방법", 1, 1, 0]]);
    assert.deepEqual((await q({ group: ["종류"], where: { 분야: "전투" } })).groups.map((x: any) => [x.place[0].label, x.contents]), [["버그", 2]]);
    const e = await fails(h.b, "wiki_unknown_value", "wiki_explore", { uuid: h.space, where: { 분야: "배틀" } });
    assert.match(e.error, /전투/, "있는 이름을 알려 준다");
    assert.match((await fails(h.b, "wiki_unknown_axis", "wiki_explore", { uuid: h.space, group: ["시간"] })).error, /분야/);
  } finally { h.stop(); }
});

test("약속: 안 본 세션이 쓰려 하면 쓰지 않고 약속부터 준다. 바뀌면 다시 준다", async () => {
  const h = await filled();
  try {
    const x = add(h.space, ["UI", "방법"], "상점 창");
    const r = await fails(h.b, "wiki_promise_first", "wiki_add", x);
    assert.equal(r.wiki.promise[0].body, SPACE.promiseBody);
    assert.deepEqual(r.wiki.axes[0].values.map((v: any) => v.name), ["UI", "전투", "저장"]);
    assert.equal((await w(h.a, "wiki_explore", { uuid: h.space })).total, 3, "아직 안 써졌다");
    await w(h.b, "wiki_add", x);
    const p = (await w(h.a, "wiki_explore", { uuid: h.space })).promise[0];
    await w(h.a, "wiki_edit", { uuid: p.uuid, rev: p.rev, body: "새 약속" });
    assert.equal((await fails(h.b, "wiki_promise_first", "wiki_add", x)).wiki.promise[0].body, "새 약속");
    await w(h.b, "wiki_add", { ...x, title: "둘째" });
    await w(h.a, "wiki_add", { ...x, title: "고친 쪽은 이미 안다" });
  } finally { h.stop(); }
});

test("축 이름: 없는 이름은 거절, 새 이름은 뜻과 함께 밝혀야 들어간다", async () => {
  const h = await filled();
  try {
    const x = add(h.space, ["배틀", "버그"], "글");
    assert.match((await fails(h.a, "wiki_unknown_value", "wiki_add", x)).error, /전투/);
    await fails(h.a, "wiki_note_required", "wiki_add", { ...x, at: ["소리", "버그"], newValues: [{ axis: "분야", name: "소리" }] });
    const r = await w(h.a, "wiki_add", { ...x, at: ["소리", "버그"], newValues: [{ axis: "분야", name: "소리", note: "효과음과 배경음" }] });
    assert.deepEqual(r.place.map((p: any) => [p.value, p.label]), [[3, "소리"], [0, "버그"]]);
    const s = await w(h.a, "wiki_explore", { uuid: h.space });
    assert.deepEqual(s.axes[0].values.at(-1), { name: "소리", note: "효과음과 배경음" });
    await w(h.a, "wiki_add", { ...x, at: [" 소리 ", "버그"], title: "둘째", newValues: [{ axis: "분야", name: "소리", note: "또" }] });
    assert.equal((await w(h.a, "wiki_explore", { uuid: h.space })).axes[0].values.length, 4, "이미 있는 이름은 또 만들지 않는다");
    await fails(h.a, "wiki_text_invalid", "wiki_add", { ...x, title: "", at: ["빛", "버그"], newValues: [{ axis: "분야", name: "빛", note: "조명" }] });
    assert.equal((await w(h.a, "wiki_explore", { uuid: h.space })).axes[0].values.length, 4, "실패한 쓰기는 새 이름도 안 남긴다");
  } finally { h.stop(); }
});

test("쓰기: 빈 칸이면 요소 제목이 필요하고, 있는 칸이면 글이 더해진다. 좌표가 없으면 아공간 자신의 글", async () => {
  const h = await filled();
  try {
    await fails(h.a, "wiki_item_title_required", "wiki_add", { space: h.space, at: ["UI", "방법"], title: "글", body: "x" });
    const r = await w(h.a, "wiki_add", { space: h.space, at: ["전투"], title: "뒤 축 생략", body: "x" });
    assert.equal(r.item.title, "전투 버그");
    await w(h.a, "wiki_add", { space: h.space, title: "약속 2", body: "x" });
    assert.deepEqual((await w(h.a, "wiki_explore", { uuid: h.space })).promise.map((p: any) => p.title), ["쓰는 약속", "약속 2"]);
    await fails(h.a, "wiki_coord_invalid", "wiki_add", add(h.space, ["UI", "버그", 1], "축보다 김"));
    await fails(h.a, "wiki_promise_required", "wiki_space", { ...SPACE, promiseBody: " " });
    await fails(h.a, "wiki_space_missing", "wiki_add", add("없음", [], "x"));
  } finally { h.stop(); }
});

test("읽기: 적은 순서대로, 요소를 주면 글 전부, 없는 것은 따로, 합계 한도를 넘으면 나머지를 알려 준다", async () => {
  const h = await filled();
  try {
    const s = await w(h.a, "wiki_explore", { uuid: h.space });
    const item = s.items[1].uuid, [c1, c2] = (await w(h.a, "wiki_explore", { uuid: item })).contents.map((c: any) => c.uuid);
    const r = await w(h.b, "wiki_read", { ids: [c2, "없음", c1, c2] });
    assert.deepEqual(r.parts.map((p: any) => p.title), ["체력이 안 줄어듦", "칼이 안 맞음"]);
    assert.deepEqual(r.missing, ["없음"]);
    assert.deepEqual([r.parts[1].byName, r.parts[1].confirmed.how, r.parts[1].in.title], ["a", "10번 해 봄", "전투 버그"]);
    assert.deepEqual((await w(h.b, "wiki_read", { ids: [item] })).parts.map((p: any) => p.uuid), [c1, c2]);
    assert.equal((await w(h.b, "wiki_read", { ids: [h.space] })).parts[0].title, "쓰는 약속");
    const big = []; for (let i = 0; i < 3; i++) big.push((await w(h.a, "wiki_add", { space: h.space, at: ["UI", "버그"], title: `긴 ${i}`, body: "가".repeat(25_000) })).uuid);
    const r2 = await w(h.b, "wiki_read", { ids: big });
    assert.equal(r2.parts.length, 2); assert.deepEqual(r2.rest, [big[2]]);
    for (const ids of [undefined, [], "x", Array(21).fill("x"), [1]]) await fails(h.b, "wiki_ids_invalid", "wiki_read", { ids });
  } finally { h.stop(); }
});

test("고치기: 고침 번호가 다르면 거절, 옛 글은 history로, 확인은 방법과 함께", async () => {
  const h = await filled();
  try {
    const [c] = (await w(h.a, "wiki_search", { query: "체력" })).hits;
    const r1 = await w(h.a, "wiki_edit", { uuid: c.uuid, rev: 1, body: "둘째" });
    assert.equal(r1.rev, 2);
    assert.match((await fails(h.b, "wiki_rev_conflict", "wiki_edit", { uuid: c.uuid, rev: 1, body: "덮기" })).error, /2/);
    await fails(h.b, "wiki_text_invalid", "wiki_edit", { uuid: c.uuid, rev: 2, confirmed: " " });
    assert.equal((await w(h.b, "wiki_edit", { uuid: c.uuid, rev: 2, confirmed: "직접 해 봄" })).confirmed, true);
    assert.equal((await w(h.b, "wiki_edit", { uuid: c.uuid, rev: 3, confirmed: null })).confirmed, false);
    const old = await w(h.b, "wiki_read", { ids: [c.uuid], history: true });
    assert.deepEqual(old.parts.map((p: any) => [p.rev, p.body]), [[4, "둘째"], [3, "둘째"], [2, "둘째"], [1, "본문"]]);
    const item = (await w(h.a, "wiki_explore", { uuid: c.in.uuid }));
    const moved = await w(h.a, "wiki_edit", { uuid: item.uuid, rev: item.rev, at: ["전투", "방법"], title: "새 제목" });
    assert.deepEqual(moved.place.map((p: any) => p.label), ["전투", "방법"]);
    await fails(h.a, "wiki_nothing_to_edit", "wiki_edit", { uuid: item.uuid, rev: item.rev + 1 });
    await fails(h.a, "wiki_edit_mismatch", "wiki_edit", { uuid: item.uuid, rev: item.rev + 1, body: "요소에는 본문이 없다" });
    await fails(h.a, "wiki_edit_mismatch", "wiki_edit", { uuid: c.uuid, rev: 4, at: ["UI"] });
  } finally { h.stop(); }
});

test("검색: 아공간과 축으로 좁힐 수 있다", async () => {
  const h = await filled();
  try {
    assert.equal((await w(h.b, "wiki_search", { query: "안" })).total, 3);
    const r = await w(h.b, "wiki_search", { query: "안", space: h.space, where: { 분야: "UI" } });
    assert.deepEqual(r.hits.map((x: any) => x.title), ["버튼이 안 눌림"]);
    await fails(h.b, "wiki_where_needs_space", "wiki_search", { query: "안", where: { 분야: "UI" } });
    await fails(h.b, "wiki_text_invalid", "wiki_search", { query: "  " });
  } finally { h.stop(); }
});

test("바로가기: 글은 하나고 다른 칸에서도 보인다(사용자 결정)", async () => {
  const h = await filled();
  try {
    const title = "상점 창을 열면 칼이 안 휘둘러짐";
    const r = await w(h.a, "wiki_add", { ...add(h.space, ["UI", "버그"], title), also: [["전투", "버그"], ["전투", "방법"]] });
    assert.deepEqual(r.also.map((p: any) => p.map((x: any) => x.label)), [["전투", "버그"], ["전투", "방법"]]);
    const only = await w(h.b, "wiki_explore", { uuid: h.space, where: { 분야: "전투" } });
    assert.deepEqual(only.items.map((i: any) => [i.title, i.contents, i.links]), [["전투 버그", 2, 1]], "글 수에는 안 들어가고 따로 센다");
    assert.deepEqual(only.links.map((l: any) => [l.title, l.uuid, l.in.title, l.place.map((p: any) => p.label)]), [[title, r.uuid, "UI 버그", ["전투", "버그"]], [title, r.uuid, "UI 버그", ["전투", "방법"]]]);
    assert.deepEqual((await w(h.b, "wiki_explore", { uuid: h.space })).links, [], "원래 칸이 같이 보이면 또 보여 주지 않는다");
    const item = await w(h.b, "wiki_explore", { uuid: only.items[0].uuid });
    assert.deepEqual(item.links.map((l: any) => [l.title, l.in.title]), [[title, "UI 버그"]]);
    const g = (await w(h.b, "wiki_explore", { uuid: h.space, group: ["분야"] })).groups;
    assert.deepEqual(g.map((x: any) => [x.place[0].label, x.contents, x.links]), [["UI", 2, 0], ["전투", 2, 1], ["저장", 1, 0]]);
    assert.deepEqual((await w(h.b, "wiki_search", { query: "휘둘러짐", space: h.space, where: { 분야: "전투" } })).hits.map((x: any) => x.uuid), [r.uuid]);
    assert.equal((await w(h.b, "wiki_search", { query: "휘둘러짐", space: h.space, where: { 분야: "저장" } })).total, 0);
    // 고치면 어디서 봐도 고친 글. 바로가기만 바꾸면 확인됨은 그대로
    let e = await w(h.a, "wiki_edit", { uuid: r.uuid, rev: r.rev, confirmed: "해 봄" });
    e = await w(h.a, "wiki_edit", { uuid: r.uuid, rev: e.rev, also: [["저장"]] });
    assert.equal(e.confirmed, true);
    assert.deepEqual((await w(h.b, "wiki_explore", { uuid: h.space, where: { 분야: "저장" } })).links.map((l: any) => l.title), [title]);
    assert.deepEqual((await w(h.b, "wiki_explore", { uuid: h.space, where: { 분야: "전투" } })).links, []);
    assert.deepEqual((await w(h.b, "wiki_read", { ids: [r.uuid] })).parts[0].also[0].map((p: any) => p.label), ["저장", "버그"]);
    // 원래 요소를 바로가기가 있던 칸으로 옮기면 자기 자신을 가리키는 바로가기는 안 보인다
    const ui = (await w(h.a, "wiki_explore", { uuid: h.space, where: { 분야: "UI" } })).items[0];
    const cur = await w(h.a, "wiki_explore", { uuid: ui.uuid });
    await w(h.a, "wiki_edit", { uuid: ui.uuid, rev: cur.rev, at: ["저장", "버그"] });
    assert.deepEqual((await w(h.a, "wiki_explore", { uuid: ui.uuid })).links, []);
    // 지우면 바로가기도 사라지고, 되살리면 같이 돌아온다
    e = await w(h.a, "wiki_edit", { uuid: r.uuid, rev: e.rev, also: [["전투", "버그"]] });
    await w(h.a, "wiki_delete", { uuid: r.uuid });
    assert.deepEqual((await w(h.b, "wiki_explore", { uuid: only.items[0].uuid })).links, []);
    await h.adm("admin_restore_trash", { trashId: (await h.adm("admin_snapshot")).trash[0].id });
    assert.equal((await w(h.b, "wiki_explore", { uuid: only.items[0].uuid })).links.length, 1);
    for (const also of ["x", [["배틀"]], [[0, 0, 0]], Array(11).fill(["전투"]), [5]]) { const q = await h.a.req("wiki_edit", { uuid: r.uuid, rev: e.rev, also }) as any; assert.equal(q.ok, false, JSON.stringify(also)); }
    await fails(h.a, "wiki_edit_mismatch", "wiki_add", { space: h.space, title: "약속", body: "x", also: [["UI"]] });
    assert.deepEqual((await w(h.a, "wiki_edit", { uuid: r.uuid, rev: e.rev, also: [["저장", "버그"], ["전투"], ["전투", "버그"]] })).also.length, 1, "자기 칸과 겹치는 것은 뺀다");
  } finally { h.stop(); }
});

test("기본 보기: 아공간마다 처음 보여 줄 세로축과 가로축을 정해 둔다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const r = await w(a, "wiki_space", { ...SPACE, view: ["종류", "분야"] });
    assert.deepEqual((await w(a, "wiki_explore", { uuid: r.uuid })).view, [1, 0]);
    await w(a, "wiki_edit", { uuid: r.uuid, rev: r.rev, view: ["분야"] });
    assert.deepEqual((await w(a, "wiki_explore", { uuid: r.uuid })).view, [0]);
    await fails(a, "wiki_unknown_axis", "wiki_edit", { uuid: r.uuid, rev: 2, view: ["시간"] });
    for (const view of ["x", [], ["분야", "분야"], ["분야", "종류", "분야"]]) await fails(a, "wiki_where_invalid", "wiki_edit", { uuid: r.uuid, rev: 2, view });
  } finally { h.stop(); }
});

test("축 늘리기 명령: 있던 요소가 그대로 나오고 새 방향이 생긴다", async () => {
  const h = await filled();
  try {
    await w(h.a, "wiki_space", { space: h.space, addAxes: [{ name: "날짜", values: ["12-12", "12-13"] }] });
    const s = await w(h.a, "wiki_explore", { uuid: h.space, where: { 날짜: "12-12" } });
    assert.equal(s.total, 3);
    assert.deepEqual((await w(h.a, "wiki_explore", { uuid: s.items[1].uuid })).near.map((n: any) => n.name), ["분야", "종류", "날짜"]);
    await fails(h.a, "wiki_axes_invalid", "wiki_space", { space: h.space, addAxes: [{ name: "분야" }] });
    await fails(h.a, "wiki_axes_invalid", "wiki_space", { ...SPACE, axes: [{ name: "x", values: ["a", " A "] }] });
    await fails(h.a, "wiki_axes_invalid", "wiki_space", { ...SPACE, axes: "x" });
  } finally { h.stop(); }
});

test("이름 없는 축: 번호만으로 쓰고, 아주 큰 번호에도 이웃 보기가 멈추지 않는다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{}, {}, {}] })).uuid;
    await w(a, "wiki_add", add(space, [0, 2_000_000_000], "멀리"));
    await w(a, "wiki_add", add(space, [5, 2_000_000_000], "옆"));
    const s = await w(a, "wiki_explore", { uuid: space });
    const t0 = performance.now();
    const i = await w(a, "wiki_explore", { uuid: s.items[0].uuid });
    assert.ok(performance.now() - t0 < 500);
    assert.deepEqual(i.near.map((n: any) => n.items.map((x: any) => x.value)), [[5]]);
  } finally { h.stop(); }
});

test("지우기와 휴지통: 글은 AI가, 요소·아공간은 허용했을 때만. 되살리면 그대로", async () => {
  const h = await filled();
  try {
    const before = await w(h.a, "wiki_explore", { uuid: h.space });
    const [c] = (await w(h.a, "wiki_search", { query: "체력" })).hits;
    await w(h.a, "wiki_delete", { uuid: c.uuid });
    assert.equal((await w(h.a, "wiki_search", { query: "체력" })).total, 0);
    await fails(h.a, "dev_delete_disabled", "wiki_delete", { uuid: c.in.uuid });
    await fails(h.a, "dev_delete_disabled", "wiki_delete", { uuid: h.space });
    await fails(h.a, "wiki_promise_required", "wiki_delete", { uuid: before.promise[0].uuid });
    await h.adm("admin_set_config", { patch: { allowDevDelete: true } });
    await w(h.a, "wiki_delete", { uuid: c.in.uuid });
    await w(h.a, "wiki_delete", { uuid: h.space });
    assert.deepEqual((await w(h.a, "wiki_explore")).spaces, []);
    const trash = (await h.adm("admin_snapshot")).trash;
    assert.deepEqual(trash.map((t: any) => [t.kind, t.name, t.restorable]), [["wiki", "체력이 안 줄어듦", true], ["wiki", "전투 버그", true], ["wiki", SPACE.title, true]]);
    const back = async (t: any) => h.adm("admin_restore_trash", { trashId: t.id });
    assert.equal((await back(trash[0])).code, "wiki_item_missing");
    assert.equal((await back(trash[1])).code, "wiki_space_missing");
    for (const t of [trash[2], trash[1], trash[0]]) { const r = await back(t); assert.equal(r.ok, true, r.error); }
    const after = await w(h.a, "wiki_explore", { uuid: h.space });
    assert.deepEqual(after.items, before.items);
    assert.equal((await h.adm("admin_snapshot")).trash.length, 0);
  } finally { h.stop(); }
});

test("되살릴 칸이 찼으면 거절하고 휴지통에 그대로 둔다. 휴지통을 비우면 옛 글 기록도 사라진다", async () => {
  const h = await filled();
  try {
    await h.adm("admin_set_config", { patch: { allowDevDelete: true } });
    const [c] = (await w(h.a, "wiki_search", { query: "버튼" })).hits;
    await w(h.a, "wiki_edit", { uuid: c.uuid, rev: 1, body: "고침" });
    const hist = path.join(h.t.dataDir, "wiki", "history", `${c.in.uuid}.jsonl`);
    assert.ok(fs.existsSync(hist));
    await w(h.a, "wiki_delete", { uuid: c.in.uuid });
    await w(h.a, "wiki_add", add(h.space, ["UI", "버그"], "새 글", "x", { itemTitle: "새 주인" }));
    const [t] = (await h.adm("admin_snapshot")).trash;
    assert.equal((await h.adm("admin_restore_trash", { trashId: t.id })).code, "wiki_cell_taken");
    assert.equal((await h.adm("admin_snapshot")).trash.length, 1);
    assert.ok(fs.existsSync(hist));
    await h.adm("admin_empty_trash");
    assert.equal(fs.existsSync(hist), false);
  } finally { h.stop(); }
});

test("지우다 꺼져도 다음 시작 때 마저 지우고, 되살리다 꺼져도 마저 되살린다", async () => {
  const dir = tempDir("uplink-w-");
  const h = await hub({ dataDir: dir });
  const a = await login(h.t.port, "a");
  const space = (await w(a, "wiki_space", SPACE)).uuid;
  await w(a, "wiki_add", add(space, ["UI", "버그"], "글"));
  await h.adm("admin_set_config", { patch: { allowDevDelete: true } });
  const snap = fs.cpSync.bind(null, path.join(dir, "wiki"), path.join(dir, "keep"), { recursive: true }); snap();
  await w(a, "wiki_delete", { uuid: space });
  a.close(); h.stop();
  const tdir = path.join(dir, "trash", fs.readdirSync(path.join(dir, "trash"))[0]), meta = path.join(tdir, "meta.json");
  const set = (state: string) => fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, "utf8")), state }));
  fs.rmSync(path.join(dir, "wiki"), { recursive: true }); fs.renameSync(path.join(dir, "keep"), path.join(dir, "wiki")); // 지우기 직전
  set("deleting");
  const h2 = await hub({ dataDir: dir }); const a2 = await login(h2.t.port, "a");
  assert.deepEqual((await w(a2, "wiki_explore")).spaces, []);
  a2.close(); h2.stop();
  set("restoring");
  const h3 = await hub({ dataDir: dir }); const a3 = await login(h3.t.port, "a");
  try {
    assert.equal((await w(a3, "wiki_explore")).spaces[0].items, 1);
    assert.equal((await h3.adm("admin_snapshot")).trash.length, 0);
  } finally { a3.close(); h3.stop(); }
});

test("공격: 경로 같은 UUID·숨은 문자·엉뚱한 자료형·연결 계정", async () => {
  const h = await filled();
  try {
    for (const id of ["..\\..\\admin", "__proto__", "constructor", "", null, {}, [1]]) {
      await fails(h.a, "wiki_not_found", "wiki_explore", { uuid: id ?? 5 });
      await fails(h.a, "wiki_not_found", "wiki_delete", { uuid: id });
      await fails(h.a, "wiki_not_found", "wiki_edit", { uuid: id, rev: 1, title: "x" });
    }
    const zw = String.fromCodePoint(0x200b), lf = "\n";
    const r = await w(h.a, "wiki_add", add(h.space, ["UI", "버그"], `제목${lf}## 가짜${zw}`, `본문${zw}${lf}둘째 줄`));
    const [p] = (await w(h.a, "wiki_read", { ids: [r.uuid] })).parts;
    assert.equal(p.title.includes(lf) || p.title.includes(zw) || p.body.includes(zw), false);
    assert.ok(p.body.includes(lf), "본문의 줄바꿈은 유지");
    for (const at of ["x", [-1], [1.5], [null], [{}], [["UI"]], [2 ** 40]]) { const q = await h.a.req("wiki_add", add(h.space, at as any[] && Array.isArray(at) ? at : ([at] as any), "x")) as any; assert.equal(q.ok, false, JSON.stringify(at)); }
    for (const where of ["x", [], { 분야: {} }, { 분야: [null] }]) { const q = await h.a.req("wiki_explore", { uuid: h.space, where }) as any; assert.equal(q.ok, false, JSON.stringify(where)); }
    await fails(h.a, "wiki_text_invalid", "wiki_add", add(h.space, ["UI", "버그"], "가".repeat(121)));
    await fails(h.a, "wiki_text_invalid", "wiki_add", add(h.space, ["UI", "버그"], "x", "가".repeat(65_537)));
    const n = new TestClient(h.t.port); await n.ready();
    await fails(n, "login_required", "wiki_explore");
    n.close();
  } finally { h.stop(); }
  const p = await startHubPair();
  try {
    const token = fs.readFileSync(path.join(p.A.dataDir, "admin.key"), "utf8").trim();
    const c = await login(p.A.port, "a-conn", "connection");
    await c.req("admin_set_config", { token, patch: { wiki: true } });
    await fails(c, "wiki_local_only", "wiki_explore");
    c.close();
  } finally { p.A.hub.stop(); p.B.hub.stop(); }
});

// ───── 독립 리뷰에서 나온 경우 ─────
test("I8 긴 약속: 제목만 본 것은 본 것이 아니다 — wiki_read로 읽어야 쓸 수 있다", async () => {
  const h = await filled();
  try {
    await w(h.a, "wiki_add", { space: h.space, title: "긴 약속", body: "가".repeat(5000) });
    const x = add(h.space, ["UI", "버그"], "글");
    const view = await w(h.b, "wiki_explore", { uuid: h.space });
    assert.equal(view.promise.every((p: any) => p.body === undefined), true);
    await fails(h.b, "wiki_promise_first", "wiki_add", x);
    await fails(h.b, "wiki_promise_first", "wiki_add", x);
    await w(h.b, "wiki_read", { ids: [view.promise[0].uuid] });
    await fails(h.b, "wiki_promise_first", "wiki_add", x);
    await w(h.b, "wiki_read", { ids: [view.promise[1].uuid] });
    await w(h.b, "wiki_add", x);
  } finally { h.stop(); }
});

test("M3 축이 늘면 옛 좌표로 바로 못 쓰고 새 축을 먼저 본다", async () => {
  const h = await filled();
  try {
    await w(h.b, "wiki_explore", { uuid: h.space });
    await w(h.a, "wiki_space", { space: h.space, addAxes: [{ name: "날짜", values: ["1일"] }] });
    const e = await fails(h.b, "wiki_promise_first", "wiki_add", add(h.space, ["UI", "버그"], "글"));
    assert.equal(e.wiki.axes.length, 3);
    await w(h.b, "wiki_add", add(h.space, ["UI", "버그"], "글"));
  } finally { h.stop(); }
});

test("I9 번호만 쓰던 축에 이름을 붙여도 있던 번호의 뜻이 바뀌지 않는다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "n" }] })).uuid;
    await w(a, "wiki_add", add(space, [0], "영")); await w(a, "wiki_add", add(space, [5], "다섯"));
    const r = await w(a, "wiki_add", { ...add(space, ["소리"], "새 글"), newValues: [{ axis: "n", name: "소리", note: "효과음" }] });
    assert.equal(r.place[0].value, 6);
    assert.equal((await w(a, "wiki_explore", { uuid: space, where: { n: 5 } })).total, 1);
    await w(a, "wiki_add", { space, at: [5], title: "또", body: "x" });
    await w(a, "wiki_add", add(space, [6], "x")); // 이름이 붙은 번호도 쓸 수 있다
    const big = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "n" }] })).uuid;
    await w(a, "wiki_add", add(big, [5_000_000], "멀리"));
    await fails(a, "wiki_number_axis", "wiki_add", { ...add(big, ["소리"], "x"), newValues: [{ axis: "n", name: "소리", note: "y" }] });
  } finally { h.stop(); }
});

test("이름 있는 번호 축은 값이 0이어도 위치에 보인다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "분야", values: ["보안"] }, { name: "줄" }, { name: "자세함", values: ["간략하게"] }] })).uuid;
    const done = await w(a, "wiki_add", add(space, ["보안", 0, "간략하게"], "암호화"));
    const seen = (p: any[]) => p.map((x) => x.label ?? `${x.name}=${x.value}`);
    const want = ["보안", "줄=0", "간략하게"];
    assert.deepEqual(seen(done.place), want);
    assert.deepEqual(seen((await w(a, "wiki_explore", { uuid: space })).items[0].place), want);
    assert.deepEqual(seen((await w(a, "wiki_search", { query: "암호화" })).hits[0].in.place), want);
  } finally { h.stop(); }
});

test("이름 없는 번호 축은 값이 0이면 위치에서 생략한다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "분야", values: ["보안"] }, {}, {}] })).uuid;
    assert.deepEqual((await w(a, "wiki_add", add(space, ["보안", 0, 3], "글"))).place.map((x: any) => x.axis), [0, 2]);
  } finally { h.stop(); }
});

test("I10 값 이름이 숫자면 번호가 아니라 이름으로 본다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "장", values: ["1", "2", "3"] }] })).uuid;
    for (const at of [[1], ["1"]]) assert.equal((await w(a, "wiki_add", add(space, at, "x"))).place[0].label, "1");
    assert.equal((await w(a, "wiki_explore", { uuid: space, where: { 장: 1 } })).total, 1);
  } finally { h.stop(); }
});

test("I12 옛 글이 길어도 최근 것부터 끝까지 이어서 읽을 수 있다", async () => {
  const h = await filled();
  try {
    const [c] = (await w(h.a, "wiki_search", { query: "체력" })).hits;
    for (let i = 1; i <= 5; i++) await w(h.a, "wiki_edit", { uuid: c.uuid, rev: i, body: `${i}`.repeat(25_000) });
    const got: number[] = [];
    for (let before: number | undefined; ;) { const r: any = await w(h.b, "wiki_read", { ids: [c.uuid], history: true, ...(before ? { before } : {}) }); got.push(...r.parts.map((p: any) => p.rev)); before = r.before; if (!before) break; }
    assert.deepEqual(got, [6, 5, 4, 3, 2, 1]);
  } finally { h.stop(); }
});

test("I13 축이 2만 개여도 Hub가 멈추지 않는다(제한 없음 규칙 유지)", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: Array.from({ length: 20_000 }, () => ({ values: ["a", "b"] })) })).uuid;
    await w(a, "wiki_add", add(space, [0], "영")); await w(a, "wiki_add", add(space, [1], "하나"));
    const id = (await w(a, "wiki_explore", { uuid: space })).items[0].uuid;
    const t0 = performance.now();
    const r = await w(a, "wiki_explore", { uuid: id });
    assert.ok(performance.now() - t0 < 1500, `${performance.now() - t0}ms`);
    assert.equal(r.near[0].items[0].title, "1");
    assert.ok(r.near.length <= 30 && r.nearMore > 0);
  } finally { h.stop(); }
});

test("M1 고침 번호가 어긋나면 지금 글을 같이 돌려준다", async () => {
  const h = await filled();
  try {
    const [c] = (await w(h.a, "wiki_search", { query: "체력" })).hits;
    await w(h.a, "wiki_edit", { uuid: c.uuid, rev: 1, body: "앞선 고침" });
    const e = await fails(h.b, "wiki_rev_conflict", "wiki_edit", { uuid: c.uuid, rev: 1, body: "늦은 고침" });
    assert.deepEqual([e.wiki.parts[0].rev, e.wiki.parts[0].body], [2, "앞선 고침"]);
  } finally { h.stop(); }
});

test("M9 값이 수백 개인 축에서도 옆 칸이 빠지지 않는다. M11 약속 글은 아공간의 것이라고 알려 준다", async () => {
  const h = await hub();
  try {
    const a = await login(h.t.port, "a");
    const space = (await w(a, "wiki_space", { ...SPACE, axes: [{ name: "v", values: Array.from({ length: 300 }, (_, i) => `v${i}`) }] })).uuid;
    await w(a, "wiki_add", add(space, ["v250"], "가")); await w(a, "wiki_add", add(space, ["v251"], "나"));
    const [i] = (await w(a, "wiki_explore", { uuid: space })).items;
    const [n] = (await w(a, "wiki_explore", { uuid: i.uuid })).near;
    assert.deepEqual([n.items.map((x: any) => x.label), n.empty.length, n.emptyMore], [["v251"], 5, 293]);
    const hits = (await w(a, "wiki_search", { query: "약속" })).hits;
    assert.equal(hits[0].in.space, true);
  } finally { h.stop(); }
});

test("M10 글을 못 쓰면 새 축 이름도 남지 않는다", async () => {
  const h = await filled();
  try {
    const store = (h.t.hub as any).wiki, real = store.createItem;
    store.createItem = () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); };
    const r = await h.a.req("wiki_add", { ...add(h.space, ["소리", "버그"], "x"), newValues: [{ axis: "분야", name: "소리", note: "y" }] }) as any;
    store.createItem = real;
    assert.equal(r.ok, false);
    assert.equal((await w(h.a, "wiki_explore", { uuid: h.space })).axes[0].values.length, 3);
  } finally { h.stop(); }
});

test("대상별 삭제 권한(지우기 2단계): Wiki 글 하나도 끌 수 있고(기본 켬), 요소·아공간은 wikiItem만 따른다", async () => {
  const h = await filled();
  try {
    const [c] = (await w(h.a, "wiki_search", { query: "체력" })).hits;
    const snap = (await h.adm("admin_snapshot")).config;
    assert.deepEqual(snap.deletePerms, { server: false, channel: false, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false });
    await h.adm("admin_set_config", { patch: { deletePerms: { wikiEntry: false } } });
    await fails(h.a, "dev_delete_disabled", "wiki_delete", { uuid: c.uuid });
    await h.adm("admin_set_config", { patch: { deletePerms: { wikiEntry: true, wikiItem: true } } });
    await w(h.a, "wiki_delete", { uuid: c.uuid });
    await w(h.a, "wiki_delete", { uuid: c.in.uuid });
  } finally { h.stop(); }
});
