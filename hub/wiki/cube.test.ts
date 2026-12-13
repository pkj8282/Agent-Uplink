// 아공간의 축 계산(v3.3). 시험 이름의 따옴표는 사용자 설계(Wiki.md)의 문장이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Cube, parseCoord } from "./cube.js";

interface Item { uuid: string; at: readonly number[] }
const it = (uuid: string, ...at: number[]): Item => ({ uuid, at });
function cube(dims: number, ...items: Item[]) {
  const c = new Cube<Item>(dims);
  for (const i of items) assert.equal(c.add(i), true, i.uuid);
  return c;
}
const ids = (l: Iterable<Item>) => [...l].map((i) => i.uuid).sort();
const where = (o: Record<number, number[]>) => new Map(Object.entries(o).map(([k, v]) => [Number(k), new Set(v)]));

test("'4차원 5차원 이렇게 축 개수를 설정하고 만들 수 있다 … 직접적인 제한이 없으며': 1~1,000차원이 같은 코드로 된다", () => {
  for (const n of [1, 2, 3, 4, 5, 10, 100, 1000]) {
    const last = Array.from({ length: n }, (_, i) => (i === n - 1 ? 7 : 0));
    const c = cube(n, it("처음"), it("끝", ...last));
    assert.equal(c.get(last)?.uuid, "끝");
    assert.equal(c.get([])?.uuid, "처음");
    assert.equal(c.get(Array(n).fill(0))?.uuid, "처음");
  }
});

// 사용자 예시 표: x = 보안·개발·기술 정리, y = 줄
const table = () => cube(2, it("암호화", 0, 0), it("데이터베이스", 1, 0), it("재귀형", 2, 0), it("ZeroTrust", 0, 1), it("자료형", 2, 1));

test("'x, y 처럼 2차원은 분류 해볼 수 있다': 표의 칸과 [비어있음]", () => {
  const c = table();
  assert.equal(c.get([2, 1])?.uuid, "자료형");
  assert.equal(c.get([1, 1]), undefined, "개발의 둘째 줄은 비어 있음");
});

test("'(1차원적 분류도 가능하다)': 2차원에서 축 하나만으로 고른다", () => {
  assert.deepEqual(ids(table().select(where({ 0: [0] }))), ["ZeroTrust", "암호화"].sort());
  assert.deepEqual(ids(table().select(where({ 1: [1] }))), ["ZeroTrust", "자료형"].sort());
});

test("'z: 0 (간략하게) z: 1 (세세하게)': 같은 표가 z마다 한 장씩, 서로 섞이지 않는다", () => {
  const c = cube(3, it("짧게", 1, 0, 0), it("길게", 1, 0, 1), it("연구", 1, 0, 2));
  for (const [z, name] of [[0, "짧게"], [1, "길게"], [2, "연구"]] as const) assert.deepEqual(ids(c.select(where({ 2: [z] }))), [name]);
});

test("'한 개 밖에 없으면 w: 0 인 것과 마찬가지여서 생략': 뒤 축을 안 적은 좌표 = 0을 적은 좌표", () => {
  assert.deepEqual(parseCoord([0, 0, 1, 0], 4), [0, 0, 1]);
  const c = cube(4, it("a", 0, 0, 1));
  assert.equal(c.get([0, 0, 1, 0])?.uuid, "a");
  assert.equal(c.add(it("b", 0, 0, 1, 0)), false, "같은 칸이라 또 못 넣는다");
});

test("'늘리는 것만 허용한다': 늘려도 있던 요소의 좌표가 그대로고, 줄이기는 거절한다", () => {
  const c = table();
  const before = JSON.stringify([...c.select(new Map())]);
  assert.equal(c.extend(5), true);
  assert.equal(JSON.stringify([...c.select(new Map())]), before);
  assert.deepEqual(ids(c.select(where({ 4: [0] }))), ids(table().select(new Map())), "모두 새 축의 0번에 있다");
  assert.equal(c.add(it("새것", 2, 1, 0, 0, 3)), true);
  assert.equal(c.get([2, 1])?.uuid, "자료형");
  assert.equal(c.extend(4), false);
  assert.equal(c.dims, 5);
});

test("'경우의 수를 기하급수적으로': 칸 수가 아무리 커도 쓴 만큼만 자리를 차지한다", () => {
  const c = cube(50, it("멀리", ...Array(50).fill(999))); // 1000^50칸
  assert.equal(c.size, 1);
  assert.equal(c.get(Array(50).fill(999))?.uuid, "멀리");
});

test("다이스: 여러 축에서 값 몇 개씩", () => {
  const c = cube(2, it("UI버그", 0, 0), it("전투버그", 1, 0), it("저장버그", 2, 0), it("UI방법", 0, 1));
  assert.deepEqual(ids(c.select(where({ 0: [0, 1], 1: [0] }))), ["UI버그", "전투버그"].sort());
});

test("롤업과 드릴다운: 접은 묶음을 펼치면 그 안의 요소가 빠짐없이 한 번씩 나온다(무작위 4차원)", () => {
  let s = 7; const r = (n: number) => (s = (s * 48271) % 2147483647) % n;
  const c = new Cube<Item>(4);
  for (let i = 0; i < 300; i++) c.add(it(`i${i}`, r(4), r(3), r(5), r(2)));
  for (const axes of [[0], [1, 3], [3, 0, 2], [0, 1, 2, 3]]) {
    const rows = c.group(axes, new Map());
    assert.equal(rows.reduce((n, g) => n + g.items.length, 0), c.size);
    for (const g of rows) assert.deepEqual(ids(g.items), ids(c.select(where(Object.fromEntries(axes.map((a, i) => [a, [g.at[i]]]))))));
  }
  assert.equal(c.group([], new Map())[0].items.length, c.size, "모든 축을 접으면 한 줄");
});

test("이웃: 축마다 한 칸만 다른 요소와 빈 칸. 축을 늘리면 방향이 늘어난다", () => {
  const c = cube(2, it("UI버그", 0, 0), it("전투버그", 1, 0), it("저장버그", 2, 0), it("저장방법", 2, 1));
  const near = (sizes: number[]) => c.neighbors([1, 0], sizes.map((n) => Array.from({ length: n }, (_, i) => i))).map((n) => ({ axis: n.axis, 있음: ids(n.items), 빈칸: n.empty }));
  assert.deepEqual(near([3, 2]), [{ axis: 0, 있음: ["UI버그", "저장버그"].sort(), 빈칸: [] }, { axis: 1, 있음: [], 빈칸: [1] }]);
  c.extend(3);
  c.add(it("전투버그자세히", 1, 0, 1));
  assert.deepEqual(near([3, 2, 2])[2], { axis: 2, 있음: ["전투버그자세히"], 빈칸: [] });
});

test("옮기기·지우기: 찬 칸으로는 못 옮기고 원래 자리에 남는다", () => {
  const c = cube(2, it("a", 0, 0), it("b", 1, 1));
  assert.equal(c.move("a", it("a", 1, 1)), false);
  assert.equal(c.get([0, 0])?.uuid, "a");
  assert.equal(c.move("a", it("a", 0, 1)), true);
  assert.equal(c.get([0, 0]), undefined);
  c.remove("b");
  assert.equal(c.get([1, 1]), undefined);
  assert.equal(c.size, 1);
});

test("parseCoord: 이상한 좌표는 거절", () => {
  for (const bad of [null, "0", [1.5], [-1], ["1"], [NaN], [2 ** 40], [0, 0, 0], [[0]]]) assert.equal(parseCoord(bad, 2), null, JSON.stringify(bad));
  assert.deepEqual(parseCoord([], 2), []);
  assert.deepEqual(parseCoord([0, 0], 2), []);
});

test("다음 판 준비 — 'A, B, C, D … 2, 3, 4, 4': 낮은 쪽 차원까지만 겹쳐 보면 사용자 규칙과 같다", () => {
  const dims = { A: 2, B: 3, C: 4, D: 4 };
  const common = (p: keyof typeof dims, q: keyof typeof dims) => Math.min(dims[p], dims[q]);
  assert.deepEqual([common("A", "B"), common("A", "D"), common("B", "C"), common("C", "D")], [2, 2, 3, 4]);
  // A의 (1,0)을 B에 겹치면 B에서 앞 두 축이 (1,0)인 요소 전부
  const B = cube(3, it("b0", 1, 0, 0), it("b1", 1, 0, 1), it("b2", 2, 0, 0));
  assert.deepEqual(ids(B.select(where({ 0: [1], 1: [0] }))), ["b0", "b1"]);
});
