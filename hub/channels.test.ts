import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ChannelStore } from "./channels.js";
import { tempDir } from "./testing.js";

function tmp(): string { return tempDir("uplink-ch-"); }

test("register한 채널에 append하면 seq가 채널별로 1부터 증가한다", () => {
  const s = new ChannelStore({ dir: tmp() });
  s.register({ id: "lobby", kind: "server", label: "main/lobby", members: null });
  assert.equal(s.append("lobby", "u1", "A", "첫").seq, 1);
  assert.equal(s.append("lobby", "u2", "B", "둘").seq, 2);
});

test("채널마다 seq가 독립이다", () => {
  const s = new ChannelStore({ dir: tmp() });
  s.register({ id: "lobby", kind: "server", label: "l", members: null });
  s.register({ id: "dmX", kind: "dm", label: "A-B", members: ["u1", "u2"] });
  s.append("lobby", "u1", "A", "x");
  assert.equal(s.append("dmX", "u1", "A", "y").seq, 1);
});

test("recent는 최근 N개를 순서대로 준다", () => {
  const s = new ChannelStore({ dir: tmp(), ringSize: 3 });
  s.register({ id: "lobby", kind: "server", label: "l", members: null });
  for (let i = 1; i <= 5; i++) s.append("lobby", "u1", "A", "m" + i);
  assert.deepEqual(s.recent("lobby", 10).map((m) => m.text), ["m3", "m4", "m5"]);
});

test("register는 JSONL에서 seq와 메시지를 복원한다", () => {
  const dir = tmp();
  const s1 = new ChannelStore({ dir });
  s1.register({ id: "lobby", kind: "server", label: "l", members: null });
  s1.append("lobby", "u1", "A", "영속");
  const s2 = new ChannelStore({ dir });
  s2.register({ id: "lobby", kind: "server", label: "l", members: null });
  assert.equal(s2.recent("lobby", 10).length, 1);
  assert.equal(s2.append("lobby", "u1", "A", "다음").seq, 2);
});

test("없는 채널에 append하면 예외를 던진다", () => {
  const s = new ChannelStore({ dir: tmp() });
  assert.throws(() => s.append("nope", "u1", "A", "x"), /Channel not found/);
});

test("unregister한 채널은 getChannel에서 사라지고 append가 거부된다", () => {
  const s = new ChannelStore({ dir: tmp() });
  s.register({ id: "c1", kind: "server", label: "A/c", members: null });
  s.append("c1", "u1", "A", "x");
  assert.equal(s.unregister("c1"), true);
  assert.equal(s.getChannel("c1"), undefined);
  assert.throws(() => s.append("c1", "u1", "A", "y"), /Channel not found/);
});

test("시작 시간: 꽉 찬 채널 4개(1,000건 × 한글 1,400자) 적재가 감독 검사 때문에 느려지지 않는다(v2.1.2 최종 리뷰 ①)", () => {
  const dir = tempDir("uplink-ch-");
  fs.mkdirSync(path.join(dir, "servers"), { recursive: true });
  const body = "가".repeat(1400);
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
  for (const id of ids) {
    const lines: string[] = [];
    for (let i = 1; i <= 1000; i++) lines.push(JSON.stringify({ seq: i, ts: i, channelId: id, from: "u1", fromName: "기획", text: body }));
    fs.writeFileSync(path.join(dir, "servers", `${id}.jsonl`), lines.join(String.fromCharCode(10)) + String.fromCharCode(10));
  }
  // 부하가 걸린 PC에서 가끔 실패하던 절대 시간 비교 대신(v3.1): 같은 파일을 그냥 읽고 푸는 기준 시간과 비교하고, 3번 중 가장 빠른 값을 쓴다.
  // 감독 검사가 줄마다 무거워지면(v2.1.2 때 문제) 기준의 여러 배로 늘어나 여전히 잡힌다.
  const best = (fn: () => void) => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); fn(); return performance.now() - t; }));
  const base = best(() => { for (const id of ids) for (const l of fs.readFileSync(path.join(dir, "servers", `${id}.jsonl`), "utf8").split(String.fromCharCode(10))) if (l) JSON.parse(l); });
  let s!: ChannelStore;
  const ms = best(() => {
    s = new ChannelStore({ dir });
    for (const id of ids) s.register({ id, kind: "server", label: `S/${id.slice(0, 4)}`, members: null });
  });
  assert.equal(s.recent(ids[3], 1)[0].seq, 1000);
  assert.ok(ms < Math.max(1500, base * 8), `적재 ${ms.toFixed(0)}ms, 기준(읽기·풀기) ${base.toFixed(0)}ms (MCP의 Hub 기동 대기는 약 3초)`);
});

test("prune: 고른 메시지만 파일·메모리에서 지우고, 다음 append는 seq를 이어 간다(v3.0 로컬 정리)", () => {
  const dir = tmp();
  const s = new ChannelStore({ dir });
  s.register({ id: "c", kind: "server", label: "S/c", members: null });
  for (const t of ["a", "b", "c", "d"]) s.append("c", "u", "n", t);
  assert.equal(s.prune("c", (m) => m.seq > 2), 2);
  assert.deepEqual(s.recent("c", 10).map((m) => m.text), ["c", "d"]);
  const file = fs.readFileSync(path.join(dir, "servers", "c.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).text);
  assert.deepEqual(file, ["c", "d"]);
  assert.equal(s.append("c", "u", "n", "e").seq, 5);
  assert.equal(s.prune("nope", () => false), 0);
  // 다시 열어도 seq가 이어진다
  const s2 = new ChannelStore({ dir });
  s2.register({ id: "c", kind: "server", label: "S/c", members: null });
  assert.equal(s2.append("c", "u", "n", "f").seq, 6);
});

// ───── 읽은 위치 뒤의 글 읽기(v3.2) ─────
function filled(n: number, ringSize = 3, dir = tmp()) {
  const s = new ChannelStore({ dir, ringSize });
  s.register({ id: "lobby", kind: "server", label: "l", members: null });
  for (let i = 1; i <= n; i++) s.append("lobby", "u1", "A", "m" + i);
  return { s, dir };
}

test("since_reads_beyond_ring: 메모리에 없는 옛 글은 파일에서 이어 읽는다", () => {
  const { s, dir } = filled(10);
  assert.deepEqual(s.since("lobby", 2, 100).map((m) => m.seq), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(s.since("lobby", 8, 100).map((m) => m.text), ["m9", "m10"]);
  assert.deepEqual(s.since("lobby", 10, 100), []);
  assert.deepEqual(s.since("none", 0, 100), []);
  const r = new ChannelStore({ dir, ringSize: 3 });
  r.register({ id: "lobby", kind: "server", label: "l", members: null });
  assert.equal(r.lastSeq("lobby"), 10);
  assert.equal(r.since("lobby", 0, 100).length, 10);
});

test("since_limit: 상한까지만, 앞에서부터", () => {
  const { s } = filled(10);
  assert.deepEqual(s.since("lobby", 1, 4).map((m) => m.seq), [2, 3, 4, 5]);
  assert.deepEqual(s.since("lobby", 7, 2).map((m) => m.seq), [8, 9]);
});

test("since_survives_broken_lines: 파일의 손상된 줄은 건너뛰고, 파일이 사라져도 메모리 것은 준다", () => {
  const { s, dir } = filled(6);
  const f = path.join(dir, "servers", "lobby.jsonl");
  const lines = fs.readFileSync(f, "utf8").split("\n");
  lines[1] = "{손상";
  fs.writeFileSync(f, lines.join("\n"));
  assert.deepEqual(s.since("lobby", 0, 100).map((m) => m.seq), [1, 3, 4, 5, 6]);
  fs.rmSync(f);
  assert.deepEqual(s.since("lobby", 0, 100).map((m) => m.seq), [4, 5, 6]);
});

test("seq_before: 그 시각 이후 첫 글의 바로 앞 번호", () => {
  const s = new ChannelStore({ dir: tmp(), ringSize: 2 });
  s.register({ id: "r:x", kind: "server", label: "l", members: null });
  for (const [seq, ts] of [[1, 100], [2, 200], [3, 300], [4, 400]]) s.appendExternal("r:x", { seq, ts, from: "u", fromName: "U", text: "t" + seq });
  assert.equal(s.seqBefore("r:x", 50), 0);
  assert.equal(s.seqBefore("r:x", 200), 1);
  assert.equal(s.seqBefore("r:x", 201), 2);
  assert.equal(s.seqBefore("r:x", 400), 3);
  assert.equal(s.seqBefore("r:x", 500), 4, "없으면 마지막 번호");
  assert.equal(s.seqBefore("none", 0), 0);
});

test("raise_seq: 번호 바닥을 올리면 다음 글은 그 뒤 번호, 내리지는 않는다", () => {
  const { s } = filled(2);
  s.raiseSeq("lobby", 50);
  assert.equal(s.lastSeq("lobby"), 50);
  s.raiseSeq("lobby", 10);
  assert.equal(s.append("lobby", "u1", "A", "x").seq, 51);
  assert.deepEqual(s.since("lobby", 50, 10).map((m) => m.text), ["x"]);
});

test("since_older_with_broken_tail: 최근 줄이 손상돼 메모리가 덜 차도 파일의 옛 글을 찾는다", () => {
  const { dir } = filled(6);
  const f = path.join(dir, "servers", "lobby.jsonl");
  const lines = fs.readFileSync(f, "utf8").trim().split("\n");
  for (const broken of [[4], [3, 4, 5]]) {
    const l = [...lines];
    for (const i of broken) l[i] = "{손상";
    fs.writeFileSync(f, l.join("\n") + "\n");
    const r = new ChannelStore({ dir, ringSize: 3 });
    r.register({ id: "lobby", kind: "server", label: "l", members: null });
    const want = [1, 2, 3, 4, 5, 6].filter((n) => !broken.includes(n - 1));
    assert.deepEqual(r.since("lobby", 0, 100).map((m) => m.seq), want);
    assert.equal(r.seqBefore("lobby", 0), 0);
  }
});

test("torn_last_line: 쓰다 끊긴 마지막 줄이 있어도 다음 글이 그 줄에 붙어 깨지지 않는다(리뷰 I2)", () => {
  const { dir } = filled(2);
  const f = path.join(dir, "servers", "lobby.jsonl");
  fs.appendFileSync(f, '{"seq":3,"ts":1,"te');
  const open = () => { const s = new ChannelStore({ dir }); s.register({ id: "lobby", kind: "server", label: "l", members: null }); return s; };
  open().append("lobby", "u1", "A", "끊긴 뒤");
  assert.deepEqual(open().since("lobby", 0, 10).map((m) => m.text), ["m1", "m2", "끊긴 뒤"]);
});

test("odd_lines_skipped: from·text가 문자열이 아닌 줄은 건너뛴다(리뷰 M6)", () => {
  const { dir } = filled(1);
  fs.appendFileSync(path.join(dir, "servers", "lobby.jsonl"), '{"seq":2,"ts":1,"text":"x"}\n{"seq":3,"ts":1,"from":"u"}\n{"seq":4,"ts":1,"from":"u","fromName":"U","text":"정상"}\n');
  const s = new ChannelStore({ dir });
  s.register({ id: "lobby", kind: "server", label: "l", members: null });
  assert.deepEqual(s.recent("lobby", 10).map((m) => m.text), ["m1", "정상"]);
});

test("before: 그 번호보다 앞선 글 중 마지막 max개를 오름차순으로, 메모리에 없으면 파일에서", () => {
  const { s, dir } = filled(10);
  assert.deepEqual(s.before("lobby", Infinity, 3).map((m) => m.seq), [8, 9, 10]);
  assert.deepEqual(s.before("lobby", 8, 3).map((m) => m.seq), [5, 6, 7], "링(3개)보다 옛 글은 파일에서 읽는다");
  assert.deepEqual(s.before("lobby", 3, 5).map((m) => m.seq), [1, 2]);
  assert.deepEqual(s.before("lobby", 1, 5), []);
  assert.deepEqual(s.before("none", Infinity, 5), []);
  const r = new ChannelStore({ dir, ringSize: 3 });
  r.register({ id: "lobby", kind: "server", label: "l", members: null });
  assert.deepEqual(r.before("lobby", 5, 2).map((m) => m.text), ["m3", "m4"], "다시 켠 뒤에도 같다");
});

test("replace·insert(채팅 3단계): 글 하나를 고치고, 지운 글을 제자리 번호로 되살린다(파일·메모리 모두, 다시 켜도)", () => {
  const { s, dir } = filled(6);
  assert.equal(s.find("lobby", 2)?.text, "m2");
  assert.equal(s.replace("lobby", 2, { text: "고침", editedAt: 123 }), true);
  assert.equal(s.replace("lobby", 99, { text: "x" }), false);
  assert.equal(s.prune("lobby", (m) => m.seq !== 5), 1);
  assert.equal(s.find("lobby", 5), undefined);
  assert.equal(s.insert("lobby", { seq: 5, ts: 5, from: "u1", fromName: "A", text: "m5 되살림" }), true);
  assert.equal(s.insert("lobby", { seq: 5, ts: 5, from: "u1", fromName: "A", text: "중복" }), false, "같은 번호가 있으면 안 넣는다");
  assert.deepEqual(s.since("lobby", 0, 100).map((m) => m.seq), [1, 2, 3, 4, 5, 6]);
  const r = new ChannelStore({ dir, ringSize: 3 });
  r.register({ id: "lobby", kind: "server", label: "l", members: null });
  assert.deepEqual(r.since("lobby", 0, 100).map((m) => [m.seq, m.text]), [[1, "m1"], [2, "고침"], [3, "m3"], [4, "m4"], [5, "m5 되살림"], [6, "m6"]]);
  assert.equal(r.find("lobby", 2)?.editedAt, 123);
  assert.equal(r.append("lobby", "u1", "A", "다음").seq, 7, "번호는 이어 간다");
});

test("ringAfter: 메모리의 최근 글만 주고, 더 옛 안 읽은 글이 파일에 있으면 truncated(사용자 DM 3단계 — 5초마다 부르는 셈이 파일을 읽지 않게)", () => {
  const { s, dir } = filled(5, 3);
  assert.deepEqual(s.ringAfter("lobby", 3).messages.map((m) => m.seq), [4, 5]);
  assert.equal(s.ringAfter("lobby", 3).truncated, false);
  assert.deepEqual(s.ringAfter("lobby", 5), { messages: [], truncated: false });
  const reopened = new ChannelStore({ dir, ringSize: 3 });
  reopened.register({ id: "lobby", kind: "server", label: "lobby", members: null });
  assert.deepEqual(reopened.ringAfter("lobby", 1).messages.map((m) => m.seq), [3, 4, 5]);
  assert.equal(reopened.ringAfter("lobby", 1).truncated, true, "2번은 파일에만 있다");
  assert.equal(reopened.ringAfter("lobby", 2).truncated, false);
});
