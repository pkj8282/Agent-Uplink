// 글을 잃지 않기(v3.3 독립 리뷰에서 나온 경우들). 이름 앞의 번호는 리뷰 번호.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WikiStore, WikiError } from "./store.js";
import { startTestHub, TestClient, tempDir } from "../testing.js";
import type { WikiItem } from "../../shared/wiki.js";

const A = { uuid: "acc-a", name: "A" };
const open = (dir: string) => new WikiStore({ dataDir: dir, scanMs: 0 });
const code = (c: string) => (e: unknown) => e instanceof WikiError && e.code === c;
const C = (title: string, body = "본문") => ({ title, body });

function setup() {
  const dir = tempDir("uplink-ws-");
  const s = open(dir);
  const space = s.createSpace({ title: "지식집", summary: "설명", axes: [{ name: "분야", values: [{ name: "UI" }, { name: "전투" }, { name: "저장" }] }], promise: C("약속") }, A);
  const item = s.createItem(space.uuid, [1], { title: "전투 버그", summary: "요약" }, C("칼", "첫 글"), A);
  const root = path.join(dir, "wiki");
  const fileOf = (part: string) => path.join(root, (fs.readdirSync(root, { recursive: true }) as string[]).find((f) => f.endsWith(".md") && path.basename(f).startsWith(part))!);
  return { dir, s, space, item, root, fileOf };
}
const bodies = (s: WikiStore, id: string) => (s.node(id) as WikiItem).contents.map((c) => c.body);
/** 잠깐 fs 함수를 바꿔 실패를 흉내 낸다. */
function broken<T>(fn: keyof typeof fs, when: (p: string) => boolean, run: () => T, err = "EPERM"): T {
  const real = (fs as any)[fn];
  (fs as any)[fn] = (p: any, ...r: any[]) => { if (when(String(p))) throw Object.assign(new Error(err), { code: err }); return real.call(fs, p, ...r); };
  try { return run(); } finally { (fs as any)[fn] = real; }
}

test("C1 지우기가 중간에 실패하면 되돌리고, 그 뒤에 쓴 글은 다시 켜도 남는다", async () => {
  const dir = tempDir("uplink-ws-");
  const start = async () => {
    const t = await startTestHub({ dataDir: dir });
    const token = fs.readFileSync(path.join(dir, "admin.key"), "utf8").trim();
    const c = new TestClient(t.port); await c.ready();
    await c.req("admin_set_config", { token, patch: { wiki: true, allowDevDelete: true } }); await c.req("login", { uuid: "a", name: "a" });
    return { t, token, c, req: async (op: string, p: object) => (await c.req(op, p)) as any };
  };
  const h = await start();
  const space = (await h.req("wiki_space", { title: "S", axes: [{ name: "x", values: ["p", "q"] }], promiseTitle: "약속", promiseBody: "b" })).wiki.uuid;
  await h.req("wiki_add", { space, at: ["p"], title: "하나", body: "1", itemTitle: "가" });
  await h.req("wiki_add", { space, at: ["q"], title: "둘", body: "2", itemTitle: "나" });
  const r = await (async () => {
    const real = fs.rmSync;
    fs.rmSync = ((p: any, o: any) => { if (/나 \(/.test(String(p))) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return real(p, o); }) as typeof fs.rmSync;
    try { return await h.req("wiki_delete", { uuid: space }); } finally { fs.rmSync = real; }
  })();
  assert.equal(r.ok, false);
  const s1 = (await h.req("wiki_explore", { uuid: space })).wiki;
  assert.deepEqual(s1.items.map((i: any) => i.title), ["가", "나"], "지워진 것도 되돌아왔다");
  assert.equal((await h.req("admin_snapshot", { token: h.token })).trash.length, 0);
  assert.equal((await h.req("wiki_add", { space, at: ["p"], title: "그 뒤에 쓴 글", body: "3" })).ok, true);
  h.c.close(); h.t.hub.stop();
  const h2 = await start();
  try {
    assert.equal((await h2.req("wiki_search", { query: "그 뒤에" })).wiki.total, 1);
  } finally { h2.c.close(); h2.t.hub.stop(); }
});

test("C1 꺼져서 못 끝낸 지우기를 이어 할 때는 지금 내용을 휴지통에 담고 지운다", async () => {
  const x = setup();
  const { TrashStore } = await import("../trash.js"); const { TrashOps } = await import("../trashOps.js");
  const trash = new TrashStore({ dir: x.dir });
  const ops = new TrashOps({ dataDir: x.dir, trash, wiki: x.s, lang: () => "ko" } as any);
  const meta = trash.create("wiki", { deletedBy: "mcp", name: "지식집", wiki: { uuid: x.space.uuid, nodes: [x.space.uuid, x.item.uuid] } });
  trash.writeFile(meta.id, "wiki.json", JSON.stringify(x.s.pack(x.space.uuid))); meta.files.push("wiki.json"); trash.writeMeta(meta);
  x.s.addContent(x.item.uuid, C("나중 글"), A);
  ops.recoverPending();
  assert.deepEqual(x.s.spaces(), []);
  assert.equal(ops.restore(meta.id, false).ok, true);
  assert.deepEqual((x.s.node(x.item.uuid) as WikiItem).contents.map((c) => c.title), ["칼", "나중 글"]);
});

test("I1 같은 칸에 둘이 있던 아공간을 되살려도 둘 다 남는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  fs.writeFileSync(path.join(path.dirname(f), "다른 것.md"), fs.readFileSync(f, "utf8").replaceAll(x.item.uuid, "11111111-2222-4333-8444-555555555555").replaceAll(x.item.contents[0].uuid, "11111111-2222-4333-8444-666666666666"));
  const r = open(x.dir);
  const box = r.pack(x.space.uuid)!;
  r.drop(x.space.uuid);
  r.unpack(box);
  for (const s of [r, open(x.dir)]) {
    assert.equal(s.items(x.space.uuid).length, 2);
    assert.deepEqual(s.problems().map((p) => p.reason), ["same_cell"]);
    assert.ok(fs.existsSync(path.join(x.root, s.problems()[0].file)), "알려 주는 파일 이름이 진짜 있다");
  }
});

test("I2 지울 때 메모장으로 고친 글을 담고, 깨진 파일이 있으면 지우지 않는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("첫 글", "사람이 고친 글"));
  const box = x.s.pack(x.space.uuid) as any;
  assert.equal(box.items[0].contents[0].body, "사람이 고친 글");
  fs.writeFileSync(f, "깨짐");
  assert.throws(() => x.s.pack(x.space.uuid), code("wiki_file_broken"));
  assert.throws(() => x.s.pack(x.item.uuid), code("wiki_file_broken"));
});

test("I3 메모장에 열어 둔 옛 글을 저장해도 그 사이 AI가 쓴 글이 남는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그"), id = x.item.contents[0].uuid;
  const buffer = fs.readFileSync(f, "utf8");
  x.s.addContent(x.item.uuid, C("새 글", "AI가 더한 글"), A);
  x.s.editContent(id, 1, { body: "AI가 고친 글" }, A);
  fs.writeFileSync(f, buffer); // 아무것도 안 고치고 저장
  assert.deepEqual(bodies(x.s, x.item.uuid), ["AI가 고친 글", "AI가 더한 글"]);
  fs.writeFileSync(f, buffer.replace("첫 글", "사람이 고친 글")); // 옛 글을 고쳐서 저장
  assert.deepEqual(bodies(x.s, x.item.uuid), ["사람이 고친 글", "AI가 더한 글"]);
  const c = x.s.content(id)!.content;
  assert.equal(c.rev, 3);
  assert.deepEqual(x.s.history(id).map((h) => h.body), ["첫 글", "AI가 고친 글"], "덮인 글은 옛 글로 남는다");
  assert.deepEqual(bodies(open(x.dir), x.item.uuid), ["사람이 고친 글", "AI가 더한 글"], "합친 결과가 파일에도 있다");
});

test("I3 사람이 본문을 고치면 고침 번호가 올라 AI가 모르고 덮지 못하고, '확인됨'도 풀린다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그"), id = x.item.contents[0].uuid;
  x.s.editContent(id, 1, { confirmed: "해 봄" }, A);
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("첫 글", "사람 글"));
  assert.throws(() => x.s.editContent(id, 2, { body: "덮기" }, A), code("wiki_rev_conflict"));
  const c = x.s.content(id)!.content;
  assert.deepEqual([c.body, c.rev, c.confirmed], ["사람 글", 3, undefined]);
});

test("I4 탐색기에서 복사한 백업 파일이 원본을 밀어내지 않는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그"), sp = x.fileOf("지식집");
  for (const p of [f, sp]) for (const tail of [" - 복사본", " - Copy"]) fs.copyFileSync(p, p.replace(".md", `${tail}.md`));
  x.s.editContent(x.item.contents[0].uuid, 1, { body: "그 뒤 고침" }, A);
  const r = open(x.dir);
  assert.deepEqual(bodies(r, x.item.uuid), ["그 뒤 고침"]);
  r.addContent(x.item.uuid, C("더함"), A);
  for (const p of fs.readdirSync(path.dirname(f))) if (/Copy|복사본/.test(p)) fs.rmSync(path.join(path.dirname(f), p));
  assert.equal(bodies(open(x.dir), x.item.uuid).length, 2);
});

test("I5 요소 파일을 맨 위 폴더에 복사해도 진짜 요소가 가려지지 않는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  fs.copyFileSync(f, path.join(x.root, path.basename(f)));
  const r = open(x.dir);
  assert.equal(r.items(x.space.uuid).length, 1);
  assert.equal(r.problems().length, 1);
});

test("I6 눈에 보이는 제목·설명을 고치거나 글을 덧붙이면 반영되고, 다음 쓰기에도 사라지지 않는다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("# 전투 버그\n", "# 싸움 버그\n").replace("요약\n", "요약\n사람이 덧붙인 메모\n").replace("## 칼\n", "## 칼이 안 맞음\n"));
  const n = x.s.node(x.item.uuid) as WikiItem;
  assert.deepEqual([n.title, n.summary, n.contents[0].title], ["싸움 버그", "요약 사람이 덧붙인 메모", "칼이 안 맞음"]);
  x.s.addContent(x.item.uuid, C("더함"), A);
  const r = open(x.dir).node(x.item.uuid) as WikiItem;
  assert.deepEqual([r.title, r.summary, r.contents.length], ["싸움 버그", "요약 사람이 덧붙인 메모", 2]);
});

test("I7 시작할 때 잠깐 잠긴 파일은 풀리면 다시 나오고, 잠긴 동안 그 아공간에 새 칸을 만들지 않는다", () => {
  const x = setup();
  const r = broken("readFileSync", (p) => p.includes("전투 버그 ("), () => open(x.dir), "EBUSY");
  assert.deepEqual(r.problems().map((p) => p.reason), ["locked"]);
  broken("readFileSync", (p) => p.includes("전투 버그 ("), () => assert.throws(() => r.createItem(x.space.uuid, [1], { title: "또", summary: "" }, C("x"), A), code("wiki_busy")), "EBUSY");
  r.sync();
  assert.deepEqual(r.problems(), []);
  assert.equal(r.items(x.space.uuid).length, 1);
});

test("M4·M5·M6 켜져 있는 동안 손으로 고치고 이름 바꾸고 깨뜨린 것을 알아챈다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("첫 글", "손으로 고침"));
  x.s.sync();
  assert.equal(x.s.items(x.space.uuid)[0].contents[0].body, "손으로 고침", "열어 보지 않아도 목록·검색에 나온다");
  fs.renameSync(f, path.join(path.dirname(f), "내가 바꾼 이름.md"));
  x.s.sync();
  assert.equal(x.s.items(x.space.uuid).length, 1);
  const now = x.fileOf("전투 버그");
  fs.writeFileSync(now, "깨짐");
  x.s.sync();
  assert.deepEqual(x.s.problems().map((p) => p.reason), ["broken"]);
  const sp = x.fileOf("지식집");
  fs.rmSync(sp);
  x.s.sync();
  assert.deepEqual(x.s.spaces(), []);
  assert.deepEqual(x.s.problems().map((p) => p.reason), ["no_space"]);
});

test("M7 읽을 수 없을 만큼 큰 요소는 쓰기 전에 거절한다", () => {
  const dir = tempDir("uplink-ws-");
  const s = new WikiStore({ dataDir: dir, maxFile: 3000 });
  const sp = s.createSpace({ title: "S", summary: "", axes: [], promise: C("약속") }, A);
  const i = s.createItem(sp.uuid, [], { title: "i", summary: "" }, C("a"), A);
  assert.throws(() => s.addContent(i.uuid, C("b", "가".repeat(1000)), A), code("wiki_item_full"));
  assert.equal((new WikiStore({ dataDir: dir, maxFile: 3000 }).node(i.uuid) as WikiItem).contents.length, 1);
});

test("M8 UTF-8이 아닌 파일은 깨진 글로 굳히지 않고 읽지 못한 것으로 둔다", () => {
  const x = setup();
  const f = x.fileOf("전투 버그");
  const raw = fs.readFileSync(f);
  fs.writeFileSync(f, Buffer.concat([raw, Buffer.from([0xb0, 0xa1])])); // cp949 '가'
  assert.deepEqual(open(x.dir).problems().map((p) => p.reason), ["broken"]);
});

test("M13 글을 되살리면 있던 순서로 돌아온다", () => {
  const x = setup();
  const b = x.s.addContent(x.item.uuid, C("둘"), A); x.s.addContent(x.item.uuid, C("셋"), A);
  x.s.editContent(x.item.contents[0].uuid, 1, { body: "나중에 고침" }, A);
  const box = x.s.pack(b.uuid); x.s.drop(b.uuid); x.s.unpack(box);
  assert.deepEqual((x.s.node(x.item.uuid) as WikiItem).contents.map((c) => c.title), ["칼", "둘", "셋"]);
});

test("지운 글의 옛 모습은 휴지통을 비우면 같이 사라지고, 다른 글의 것은 남는다", () => {
  const x = setup();
  const b = x.s.addContent(x.item.uuid, C("둘", "비밀"), A);
  x.s.editContent(b.uuid, 1, { body: "고침" }, A); x.s.editContent(x.item.contents[0].uuid, 1, { body: "고침" }, A);
  x.s.drop(b.uuid);
  x.s.dropEntryHistory(x.item.uuid, b.uuid);
  assert.equal(fs.readFileSync(path.join(x.root, "history", `${x.item.uuid}.jsonl`), "utf8").includes("비밀"), false);
  assert.equal(x.s.history(x.item.contents[0].uuid).length, 1);
});
