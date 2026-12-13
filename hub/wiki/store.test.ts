import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WikiStore, WikiError } from "./store.js";
import { tempDir } from "../testing.js";

const A = { uuid: "acc-a", name: "전투-구현" }, B = { uuid: "acc-b", name: "UI-구현" };
const open = (dir: string) => new WikiStore({ dataDir: dir });
const code = (c: string) => (e: unknown) => e instanceof WikiError && e.code === c;
const AXES = [{ name: "분야", values: [{ name: "UI" }, { name: "전투" }, { name: "저장" }] }, { name: "종류", values: [{ name: "버그" }, { name: "방법" }] }];

function setup() {
  const dir = tempDir("uplink-wiki-");
  const s = open(dir);
  const space = s.createSpace({ title: "게임 개발 지식집", summary: "문제와 해결법", axes: AXES, promise: { title: "쓰는 법", body: "증상을 제목에" } }, A);
  const bug = s.createItem(space.uuid, [1, 0], { title: "전투 버그", summary: "전투 문제" }, { title: "칼이 안 맞음", body: "서버에서 검사" }, A);
  return { dir, s, space, bug };
}
/** wiki 폴더 아래 파일들(상대 경로). */
const tree = (dir: string) => fs.readdirSync(path.join(dir, "wiki"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(path.join(dir, "wiki"), path.join(f.parentPath, f.name)).replaceAll("\\", "/")).sort();
const short = (u: string) => u.slice(0, 8);

test("안 쓰면 폴더도 안 만든다", () => {
  const dir = tempDir("uplink-wiki-");
  assert.deepEqual(open(dir).spaces(), []);
  assert.equal(fs.existsSync(path.join(dir, "wiki")), false);
});

test("파일 자리: 아공간 자신의 글은 폴더 옆, 폴더 안에는 요소만(사용자 설계)", () => {
  const { dir, space, bug } = setup();
  const sp = `게임 개발 지식집 (${short(space.uuid)})`;
  assert.deepEqual(tree(dir), [`${sp}.md`, `${sp}/전투 버그 (${short(bug.uuid)}).md`].sort());
});

test("다시 켜도 같다", () => {
  const { dir, s, space, bug } = setup();
  s.addContent(bug.uuid, { title: "둘째", body: "b" }, B);
  const r = open(dir);
  assert.deepEqual(r.spaces(), s.spaces());
  assert.deepEqual(r.items(space.uuid), s.items(space.uuid));
  assert.deepEqual(r.problems(), []);
  assert.equal(r.cube(space.uuid).get([1])?.uuid, bug.uuid);
});

test("제목이 같은 요소 두 개가 서로 다른 파일로 남는다", () => {
  const { dir, s, space } = setup();
  s.createItem(space.uuid, [2, 1], { title: "전투 버그", summary: "" }, { title: "x", body: "y" }, A);
  assert.equal(tree(dir).filter((f) => f.includes("/전투 버그 (")).length, 2);
  assert.equal(open(dir).items(space.uuid).length, 2);
});

test("약속 없이는 아공간을 못 만든다", () => {
  const s = open(tempDir("uplink-wiki-"));
  assert.throws(() => s.createSpace({ title: "t", summary: "", axes: [], promise: { title: "", body: "" } }, A), code("wiki_promise_required"));
  assert.deepEqual(s.spaces(), []);
});

test("축 늘리기: 요소 파일은 한 글자도 안 바뀌고 새 축의 0번에 있다. 줄이는 길은 없다", () => {
  const { dir, s, space, bug } = setup();
  const f = path.join(dir, "wiki", tree(dir).find((x) => x.includes("/"))!);
  const before = fs.readFileSync(f, "utf8"), mtime = fs.statSync(f).mtimeMs;
  s.extendAxes(space.uuid, [{ name: "날짜", values: [{ name: "12-12" }] }, {}], A);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  assert.equal(fs.statSync(f).mtimeMs, mtime);
  const r = open(dir);
  assert.equal(r.space(space.uuid)!.axes.length, 4);
  assert.equal(new Set(r.space(space.uuid)!.axes.map((a) => a.id)).size, 4, "축마다 다른 id");
  assert.equal(r.cube(space.uuid).get([1, 0, 0, 0])?.uuid, bug.uuid);
  assert.throws(() => s.extendAxes(space.uuid, [], A), code("wiki_axes_empty"));
});

test("찬 칸에는 새 요소를 못 만들고, 찬 칸으로 못 옮긴다", () => {
  const { dir, s, space, bug } = setup();
  assert.throws(() => s.createItem(space.uuid, [1], { title: "또", summary: "" }, { title: "x", body: "y" }, B), code("wiki_cell_taken"));
  const other = s.createItem(space.uuid, [2], { title: "저장 버그", summary: "" }, { title: "x", body: "y" }, B);
  assert.throws(() => s.editNode(other.uuid, other.rev, { at: [1, 0] }, B), code("wiki_cell_taken"));
  const moved = s.editNode(other.uuid, other.rev, { at: [0, 1] }, B);
  assert.equal(moved.uuid, other.uuid, "옮겨도 같은 요소");
  assert.equal(open(dir).cube(space.uuid).get([0, 1])?.uuid, other.uuid);
  assert.equal(s.cube(space.uuid).get([2]), undefined);
  assert.equal(bug.at[0], 1);
});

test("동시에 고치기: 늦은 쪽은 거절되고 앞선 글이 남는다", () => {
  const { s, bug } = setup();
  const c0 = bug.contents[0];
  const c1 = s.editContent(c0.uuid, c0.rev, { body: "A가 고침" }, A);
  assert.equal(c1.rev, c0.rev + 1);
  assert.throws(() => s.editContent(c0.uuid, c0.rev, { body: "B가 덮음" }, B), code("wiki_rev_conflict"));
  assert.equal(s.content(c0.uuid)!.content.body, "A가 고침");
  assert.throws(() => s.editNode(bug.uuid, 99, { title: "x" }, B), code("wiki_rev_conflict"));
});

test("확인됨: 본문을 고치면 풀리고, 같이 적으면 유지. 제목만 바꾸면 그대로", () => {
  const { s, bug } = setup();
  let c = s.editContent(bug.contents[0].uuid, 1, { confirmed: "10번 해 봄" }, B);
  assert.deepEqual([c.confirmed?.how, c.confirmed?.byName], ["10번 해 봄", "UI-구현"]);
  c = s.editContent(c.uuid, c.rev, { title: "새 제목" }, A);
  assert.equal(c.confirmed?.how, "10번 해 봄");
  c = s.editContent(c.uuid, c.rev, { body: "다른 방법" }, A);
  assert.equal(c.confirmed, undefined);
  c = s.editContent(c.uuid, c.rev, { body: "또 다른 방법", confirmed: "해 봄" }, A);
  assert.equal(c.confirmed?.how, "해 봄");
  c = s.editContent(c.uuid, c.rev, { confirmed: null }, A);
  assert.equal(c.confirmed, undefined);
});

test("옛 내용이 남는다: 고치기 전 글을 순서대로 볼 수 있다(다시 켜도)", () => {
  const { dir, s, bug } = setup();
  const id = bug.contents[0].uuid;
  s.editContent(id, 1, { body: "둘째" }, B);
  s.editContent(id, 2, { body: "셋째" }, A);
  for (const x of [s, open(dir)]) assert.deepEqual(x.history(id).map((h) => [h.rev, h.body]), [[1, "서버에서 검사"], [2, "둘째"]]);
  assert.deepEqual(s.history("없음"), []);
});

test("제목을 바꾸면 파일·폴더 이름도 바뀐다", () => {
  const { dir, s, space, bug } = setup();
  s.editNode(bug.uuid, bug.rev, { title: "싸움: 버그?" }, A);
  s.editNode(space.uuid, space.rev, { title: "새 지식집" }, A);
  assert.deepEqual(tree(dir), [`새 지식집 (${short(space.uuid)}).md`, `새 지식집 (${short(space.uuid)})/싸움_ 버그_ (${short(bug.uuid)}).md`].sort());
  assert.deepEqual(open(dir).problems(), []);
});

test("이름을 못 바꿔도 동작하고, 다음 시작 때 맞춘다", () => {
  const { dir, s, space, bug } = setup();
  const real = fs.renameSync;
  fs.renameSync = ((a: string, b: string) => { if (String(b).endsWith(".md") && String(a).endsWith(".md")) throw Object.assign(new Error("x"), { code: "EBUSY" }); return real(a, b); }) as typeof fs.renameSync;
  try { s.editNode(bug.uuid, bug.rev, { title: "바뀐 제목" }, A); } finally { fs.renameSync = real; }
  assert.ok(tree(dir).some((f) => f.includes("전투 버그 (")), "옛 이름으로 남음");
  assert.equal(s.node(bug.uuid)!.title, "바뀐 제목");
  const r = open(dir);
  assert.equal(r.items(space.uuid)[0].title, "바뀐 제목");
  assert.ok(tree(dir).some((f) => f.includes("바뀐 제목 (")));
});

test("손상·겹침·짝 없는 폴더: 지우지 않고 알린다", () => {
  const { dir, s, space, bug } = setup();
  s.createItem(space.uuid, [2], { title: "저장 버그", summary: "" }, { title: "x", body: "y" }, B);
  const w = path.join(dir, "wiki"), files = tree(dir).filter((f) => f.includes("/"));
  const bugFile = path.join(w, files.find((f) => f.includes("전투 버그"))!), saveFile = path.join(w, files.find((f) => f.includes("저장 버그"))!);
  fs.copyFileSync(bugFile, path.join(path.dirname(bugFile), "복사본.md")); // 같은 UUID
  const id2 = "11111111-2222-4333-8444-555555555555";
  fs.writeFileSync(path.join(path.dirname(bugFile), "같은 칸.md"), fs.readFileSync(bugFile, "utf8").replace(bug.uuid, id2).replace(bug.contents[0].uuid, "11111111-2222-4333-8444-666666666666"));
  fs.writeFileSync(saveFile, "깨짐");
  fs.mkdirSync(path.join(w, "주인 없는 폴더 (deadbeef)")); fs.writeFileSync(path.join(w, "주인 없는 폴더 (deadbeef)", "x.md"), "y");
  const before = tree(dir);
  const r = open(dir);
  assert.deepEqual(r.problems().map((p) => p.reason).sort(), ["broken", "duplicate_uuid", "no_space", "same_cell"]);
  assert.equal(r.items(space.uuid).length, 2, "같은 칸의 둘째도 읽을 수는 있다");
  assert.ok(r.node(id2));
  assert.equal(tree(dir).length, before.length, "파일을 지우지 않는다");
  assert.equal(fs.readFileSync(saveFile, "utf8"), "깨짐");
});

test("켜져 있는 동안 메모장으로 고친 글을 덮어쓰지 않는다", () => {
  const { dir, s, bug } = setup();
  const f = path.join(dir, "wiki", tree(dir).find((x) => x.includes("/"))!);
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("서버에서 검사", "사람이 고침!!"));
  assert.equal(s.content(bug.contents[0].uuid)!.content.body, "사람이 고침!!", "읽을 때 바뀐 파일을 다시 본다");
  fs.writeFileSync(f, "깨뜨림");
  assert.throws(() => s.addContent(bug.uuid, { title: "x", body: "y" }, A), code("wiki_file_broken"));
  assert.equal(fs.readFileSync(f, "utf8"), "깨뜨림");
});

test("쓰기 실패: 오류를 알리고 메모리도 옛 글 그대로", () => {
  const { s, bug } = setup();
  const real = fs.writeFileSync;
  fs.writeFileSync = (() => { throw Object.assign(new Error("꽉 참"), { code: "ENOSPC" }); }) as typeof fs.writeFileSync;
  try { assert.throws(() => s.addContent(bug.uuid, { title: "x", body: "y" }, A)); } finally { fs.writeFileSync = real; }
  assert.equal((s.node(bug.uuid) as any).contents.length, 1);
});

test("빼기와 되돌리기: 글·요소·아공간을 통째로 꺼냈다가 같은 자리로", () => {
  const { dir, s, space, bug } = setup();
  s.addContent(bug.uuid, { title: "둘째", body: "b" }, A);
  const shot = JSON.stringify([s.spaces(), s.items(space.uuid)]);
  for (const id of [bug.contents[0].uuid, bug.uuid, space.uuid]) {
    const box = s.pack(id)!;
    s.drop(id);
    s.drop(id); // 두 번 불러도 같다(꺼졌다 다시 할 때)
    const r = open(dir);
    assert.equal(r.node(id) ?? r.content(id), undefined);
    if (id === space.uuid) assert.deepEqual(tree(dir).filter((f) => !f.startsWith("history/")), []);
    r.unpack(JSON.parse(JSON.stringify(box)));
    r.unpack(JSON.parse(JSON.stringify(box)));
    const back = open(dir);
    assert.deepEqual(back.problems(), []);
    if (id !== bug.contents[0].uuid) assert.equal(JSON.stringify([back.spaces(), back.items(space.uuid)]), shot);
    else assert.deepEqual((back.node(bug.uuid) as any).contents.map((c: any) => c.title).sort(), ["둘째", "칼이 안 맞음"].sort());
    s.reload();
  }
});

test("되돌릴 자리가 없으면 거절하고 아무것도 안 바꾼다", () => {
  const { s, space, bug } = setup();
  const box = s.pack(bug.uuid)!;
  s.drop(bug.uuid);
  s.createItem(space.uuid, [1], { title: "새 주인", summary: "" }, { title: "x", body: "y" }, A);
  assert.throws(() => s.unpack(box), code("wiki_cell_taken"));
  const inner = s.pack(s.items(space.uuid)[0].contents[0].uuid)!;
  s.drop(space.uuid);
  assert.throws(() => s.unpack(box), code("wiki_space_missing"));
  assert.throws(() => s.unpack(inner), code("wiki_item_missing"));
  for (const bad of [null, {}, { level: "item" }, { level: "space", node: { uuid: "../x" } }]) assert.throws(() => s.unpack(bad), code("wiki_file_broken"));
});
