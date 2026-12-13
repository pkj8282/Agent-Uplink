// 읽은 위치(v3.2): 계정마다 "이 채널은 몇 번까지 읽었다"만 기억한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ReadState, parseReadRecord } from "./readState.js";
import { tempDir } from "./testing.js";

const tmp = () => tempDir("uplink-read-");
const file = (dir: string, uuid: string) => path.join(dir, "readstate", `${uuid}.json`);

test("readstate_persists: 적은 위치가 다시 켜도 남고, 바뀐 것이 없으면 파일을 다시 쓰지 않는다", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  assert.equal(s.has("a"), false);
  s.set("a", []);
  assert.equal(s.has("a"), true, "볼 채널이 없어도 '옮기기 끝'을 남긴다");
  s.set("a", [["lobby", 7], ["c1", { fromTs: 5 }]]);
  const r = new ReadState({ dir });
  assert.equal(r.mark("a", "lobby"), 7);
  assert.deepEqual(r.mark("a", "c1"), { fromTs: 5 });
  assert.equal(r.mark("a", "none"), undefined);
  fs.rmSync(file(dir, "a"));
  r.set("a", []);
  r.drop("a", ["none"]);
  assert.equal(fs.existsSync(file(dir, "a")), false);
});

test("drop_max_forget: 나간 채널 지우기, 가장 큰 위치(시각 표시는 빼고), 모든 계정에서 지우기", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.set("a", [["c", 4], ["e", 1]]);
  s.set("b", [["c", 9], ["d", 1]]);
  s.set("z", [["c", { fromTs: 99999 }]]);
  assert.equal(s.maxSeq("c"), 9);
  assert.equal(s.maxSeq("none"), 0);
  s.drop("a", ["e", "none"]);
  s.drop("ghost", ["c"]);
  assert.equal(new ReadState({ dir }).mark("a", "e"), undefined);
  s.forget(new Set(["c"]));
  for (const u of ["a", "b", "z"]) assert.equal(new ReadState({ dir }).mark(u, "c"), undefined);
  assert.equal(new ReadState({ dir }).mark("b", "d"), 1);
});

test("remove_and_record: 지우면 파일도 없고, record는 원본과 따로 노는 복사본", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.set("a", [["c", 4]]);
  const r = s.record("a")!;
  r.channels.c = 100;
  assert.equal(s.mark("a", "c"), 4);
  s.remove("a");
  assert.equal(s.has("a"), false);
  assert.equal(s.record("a"), null);
  assert.equal(fs.existsSync(file(dir, "a")), false);
});

test("bad_cells_dropped: 손으로 고친 파일의 이상한 값은 그 칸만 버린다", () => {
  const r = parseReadRecord({ v: 1, channels: { good: 3, neg: -2, frac: 1.5, str: "7", nul: null, ts: { fromTs: 8 }, badts: { fromTs: "8" }, huge: 1e300, big: Number.MAX_SAFE_INTEGER } });
  assert.deepEqual(r, { v: 1, channels: { good: 3, ts: { fromTs: 8 } } });
  for (const x of [null, 1, "x", [], {}, { v: 2, channels: {} }, { v: 1 }, { v: 1, channels: [] }, { v: 1, channels: null }]) assert.equal(parseReadRecord(x), null);
  const p = parseReadRecord(JSON.parse('{"v":1,"channels":{"__proto__":{"fromTs":1},"constructor":3}}'))!;
  assert.equal(({} as any).fromTs, undefined);
  assert.equal(p.channels.constructor, 3);
});

test("proto_keys_are_not_marks: 물려받은 이름을 위치로 착각하지 않는다", () => {
  const s = new ReadState({ dir: tmp() });
  s.set("a", []);
  assert.equal(s.mark("a", "constructor"), undefined);
  assert.equal(s.mark("a", "__proto__"), undefined);
  assert.equal(s.maxSeq("constructor"), 0);
});

test("corrupt_file_kept_aside: 손상된 파일은 옆에 남기고 알린다", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "readstate"), { recursive: true });
  fs.writeFileSync(file(dir, "a"), "{손상");
  const seen: string[] = [];
  const s = new ReadState({ dir, onCorrupt: (u) => seen.push(u) });
  assert.deepEqual(seen, ["a"]);
  assert.equal(s.has("a"), false);
  assert.ok(fs.readdirSync(path.join(dir, "readstate")).some((f) => f.startsWith("a.json.corrupt-")));
});

test("unreadable_is_not_overwritten: 읽지 못한 파일·폴더는 이번 실행 동안 덮어쓰지 않는다(리뷰 M7)", () => {
  const dir = tmp();
  new ReadState({ dir }).set("a", [["c", 4]]);
  const real = fs.readFileSync, realDir = fs.readdirSync;
  const busy = () => { throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); };
  for (const patch of ["file", "dir"]) {
    let s: ReadState;
    if (patch === "file") fs.readFileSync = busy as any; else fs.readdirSync = busy as any;
    try { s = new ReadState({ dir }); } finally { fs.readFileSync = real; fs.readdirSync = realDir; }
    s.set("a", [["c", 99]]);
    assert.equal(s.mark("a", "c"), 99, "메모리로는 동작한다");
    assert.equal(new ReadState({ dir }).mark("a", "c"), 4, patch);
  }
});

test("block_keeps_file_untouched: 막은 계정은 파일을 만들지 않는다", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.block("a");
  s.set("a", [["c", 1]]);
  assert.equal(fs.existsSync(file(dir, "a")), false);
});

test("unsafe_account_file_ignored: 계정 id로 쓸 수 없는 이름의 파일은 읽지 않는다", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "readstate"), { recursive: true });
  fs.writeFileSync(path.join(dir, "readstate", "a b.json"), JSON.stringify({ v: 1, channels: { c: 50 } }));
  assert.equal(new ReadState({ dir }).maxSeq("c"), 0);
});
