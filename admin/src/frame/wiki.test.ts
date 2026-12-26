import { test } from "node:test";
import assert from "node:assert/strict";
import { backRoute, goRoute, startHistory } from "./wiki.js";

test("Wiki 방문 기록: 가면 쌓이고, 뒤로 가면 보던 위치와 함께 돌아온다", () => {
  let h = startHistory();
  assert.deepEqual([h.now.route, h.past.length], [{ page: "home" }, 0]);
  h = goRoute(h, { page: "space", uuid: "s1" }, 120);
  h = goRoute(h, { page: "item", uuid: "i1" }, 300);
  assert.deepEqual([h.now.route, h.now.scroll, h.past.length], [{ page: "item", uuid: "i1" }, 0, 2]);
  h = backRoute(h);
  assert.deepEqual([h.now.route, h.now.scroll], [{ page: "space", uuid: "s1" }, 300]);
  h = backRoute(backRoute(h));
  assert.deepEqual([h.now.route, h.past.length], [{ page: "home" }, 0], "처음에서는 더 가지 않는다");
});

test("Wiki 방문 기록: 같은 곳을 다시 누르면 쌓지 않고, 100개를 넘으면 오래된 것부터 버린다", () => {
  let h = goRoute(startHistory(), { page: "search", query: "칼" }, 0);
  assert.equal(goRoute(h, { page: "search", query: "칼" }, 40).past.length, 1);
  for (let i = 0; i < 150; i++) h = goRoute(h, { page: "item", uuid: `i${i}` }, 0);
  assert.equal(h.past.length, 100);
});
