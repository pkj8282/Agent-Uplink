// 읽은 위치(v3.2): 계정마다 "이 채널은 몇 번까지 읽었다"만 기억한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ReadState, parseReadRecord } from "./readState.js";
import { tempDir } from "./testing.js";

const tmp = () => tempDir("uplink-read-");
const file = (dir: string, uuid: string) => path.join(dir, "readstate", `${uuid}.json`);

test("readstate_persists: 만든 위치와 옮긴 위치가 다시 켜도 남는다", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  assert.equal(s.has("a"), false);
  s.init("a", 1000, [["lobby", 5]]);
  s.advance("a", new Map([["lobby", 7], ["c1", 2]]));
  const r = new ReadState({ dir });
  assert.equal(r.has("a"), true);
  assert.equal(r.mark("a", "lobby"), 7);
  assert.equal(r.mark("a", "c1"), 2);
  assert.equal(r.mark("a", "none"), undefined);
  assert.equal(r.since("a", undefined), 1000);
});

test("advance_unknown_account: 모르는 계정은 파일을 만들지 않는다", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.advance("ghost", new Map([["lobby", 1]]));
  s.join("ghost", "s1", 5, []);
  assert.equal(s.has("ghost"), false);
  assert.equal(fs.existsSync(file(dir, "ghost")), false);
});

test("join_leave: 참가하면 그 서버 채널은 지금 끝부터, 나가면 기록이 사라진다", () => {
  const s = new ReadState({ dir: tmp() });
  s.init("a", 1000, []);
  s.join("a", "srv", 2000, [["c1", 9], ["c2", 0]]);
  assert.equal(s.mark("a", "c1"), 9);
  assert.equal(s.mark("a", "c2"), 0);
  assert.equal(s.since("a", "srv"), 2000, "참가한 시각");
  assert.equal(s.since("a", "other"), 1000);
  s.leave("a", "srv", ["c1", "c2"]);
  assert.equal(s.mark("a", "c1"), undefined);
  assert.equal(s.since("a", "srv"), 1000);
});

test("max_and_forget: 채널의 가장 큰 위치(시각 표시는 빼고), 모든 계정에서 지우기", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.init("a", 1, [["c", 4]]);
  s.init("b", 1, [["c", 9], ["d", 1]]);
  s.put("z", { v: 1, start: 1, joined: {}, channels: { c: { fromTs: 99999 } } });
  assert.equal(s.maxSeq("c"), 9);
  assert.equal(s.maxSeq("none"), 0);
  s.forget(new Set(["c"]));
  for (const u of ["a", "b", "z"]) assert.equal(new ReadState({ dir }).mark(u, "c"), undefined);
  assert.equal(new ReadState({ dir }).mark("b", "d"), 1);
});

test("remove_and_record: 지우면 파일도 없고, record는 원본과 따로 노는 복사본", () => {
  const dir = tmp();
  const s = new ReadState({ dir });
  s.init("a", 1, [["c", 4]]);
  const r = s.record("a")!;
  r.channels.c = 100;
  assert.equal(s.mark("a", "c"), 4);
  s.remove("a");
  assert.equal(s.has("a"), false);
  assert.equal(s.record("a"), null);
  assert.equal(fs.existsSync(file(dir, "a")), false);
});

test("bad_cells_dropped: 손으로 고친 파일의 이상한 값은 그 칸만 버린다", () => {
  const r = parseReadRecord({
    v: 1, start: 10,
    joined: { ok: 5, bad: "x", neg: -1 },
    channels: { good: 3, neg: -2, frac: 1.5, str: "7", nul: null, ts: { fromTs: 8 }, badts: { fromTs: "8" }, huge: 1e300 },
  });
  assert.deepEqual(r, { v: 1, start: 10, joined: { ok: 5 }, channels: { good: 3, ts: { fromTs: 8 } } });
  for (const x of [null, 1, "x", [], {}, { v: 2, start: 1 }, { v: 1, start: "1" }, { v: 1, start: -1 }]) assert.equal(parseReadRecord(x), null);
  const p = parseReadRecord(JSON.parse('{"v":1,"start":1,"joined":{},"channels":{"__proto__":{"fromTs":1},"constructor":3}}'))!;
  assert.equal(({} as any).fromTs, undefined);
  assert.equal(p.channels.constructor, 3);
});

test("proto_keys_are_not_marks: 물려받은 이름을 위치로 착각하지 않는다", () => {
  const s = new ReadState({ dir: tmp() });
  s.init("a", 1, []);
  assert.equal(s.mark("a", "constructor"), undefined);
  assert.equal(s.mark("a", "__proto__"), undefined);
  assert.equal(s.since("a", "constructor"), 1);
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

test("unsafe_account_file_ignored: 계정 id로 쓸 수 없는 이름의 파일은 읽지 않는다", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "readstate"), { recursive: true });
  fs.writeFileSync(path.join(dir, "readstate", "a b.json"), JSON.stringify({ v: 1, start: 1, joined: {}, channels: { c: 50 } }));
  const s = new ReadState({ dir });
  assert.equal(s.maxSeq("c"), 0);
});
