// 새 UI 창의 크기·위치·최대화 저장: 값 검사와 화면 밖 판정.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "../../hub/testing.js";
import { keepWindowState, parseWindowState, placeWindow, readWindowState, windowStateFile, writeWindowState, type KeptWindow, type WindowState } from "./windowState.js";

const good: WindowState = { x: 100, y: 80, width: 900, height: 700, maximized: false };
const main = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1280, y: 0, width: 1280, height: 984 };

test("저장한 값을 그대로 읽는다. 모르는 칸은 버린다", () => {
  assert.deepEqual(parseWindowState(JSON.stringify({ ...good, extra: "x" })), good);
});

test("손상되거나 이상한 값은 통째로 무시한다", () => {
  const bad = [null, "", "{", "null", "[]", "1",
    ...[{ width: "900" }, { height: null }, { x: 1.5 }, { y: undefined }, { width: -1 }, { width: 0 }, { height: 1e9 }, { x: 1e9 }, { maximized: 1 }, { maximized: undefined }]
      .map((patch) => JSON.stringify({ ...good, ...patch }))];
  for (const raw of bad) assert.equal(parseWindowState(raw), null, String(raw));
});

test("최소 크기(400x480)보다 작게는 열지 않는다", () => {
  const s = parseWindowState(JSON.stringify({ ...good, width: 100, height: 200 }))!;
  assert.deepEqual([s.width, s.height], [400, 480]);
});

test("저장이 없으면 기본 1280x800", () => {
  assert.deepEqual(placeWindow(null, [main]), { width: 1280, height: 800, maximized: false });
});

test("화면 안이면 위치까지, 다른 모니터(음수 좌표)도 그대로", () => {
  assert.deepEqual(placeWindow(good, [main]), good);
  const onLeft = { ...good, x: -1000, maximized: true };
  assert.deepEqual(placeWindow(onLeft, [main, left]), onLeft);
});

test("모든 화면 밖이면 위치는 버리고 크기만 쓴다(주 화면보다 크지 않게)", () => {
  assert.deepEqual(placeWindow({ ...good, x: -1000 }, [main]), { width: 900, height: 700, maximized: false });
  assert.deepEqual(placeWindow({ x: 4000, y: 0, width: 3000, height: 2000, maximized: true }, [main]), { width: 1920, height: 1040, maximized: true });
  // 제목 줄을 잡을 수 없는 만큼만 걸친 것도 밖이다
  for (const at of [{ x: 1900, y: 100 }, { x: -880, y: 100 }, { x: 100, y: -300 }, { x: 100, y: 1035 }]) {
    assert.equal("x" in placeWindow({ ...good, ...at }, [main]), false, JSON.stringify(at));
  }
});

test("파일 쓰기·읽기: 폴더가 없으면 만들고, 실패해도 던지지 않는다", () => {
  const file = path.join(tempDir("uplink-win-"), "sub", "window-state.json");
  assert.equal(readWindowState(file), null);
  writeWindowState(file, good);
  assert.deepEqual(readWindowState(file), good);
  const blocked = path.join(file, "no", "window-state.json"); // 파일을 폴더로 쓸 수 없다
  assert.doesNotThrow(() => writeWindowState(blocked, good));
  assert.equal(readWindowState(blocked), null);
  assert.equal(fs.readdirSync(path.dirname(file)).length, 1, "임시 파일이 남지 않는다");
});

test("화면이 작아졌으면 그 화면의 작업 영역 안으로 줄이고, 줄인 쪽은 안으로 옮긴다", () => {
  const small = { x: 0, y: 0, width: 1366, height: 728 };
  assert.deepEqual(placeWindow({ x: 0, y: 0, width: 2560, height: 1400, maximized: false }, [small]), { x: 0, y: 0, width: 1366, height: 728, maximized: false });
  // 넘치는 쪽만 줄이고 옮긴다. 들어가는 쪽의 위치는 그대로
  assert.deepEqual(placeWindow({ x: 800, y: 50, width: 1600, height: 600, maximized: true }, [small]), { x: 0, y: 50, width: 1366, height: 600, maximized: true });
  // 창이 가장 많이 걸친 화면에 맞춘다(주 화면이 아니어도)
  assert.deepEqual(placeWindow({ x: -1280, y: -10, width: 1500, height: 1200, maximized: false }, [main, left]), { x: -1280, y: 0, width: 1280, height: 984, maximized: false });
  // 화면보다 작은 창은 일부가 밖에 걸쳐도 손대지 않는다
  const half = { ...good, x: 1500, y: 600 };
  assert.deepEqual(placeWindow(half, [main]), half);
});

test("임시 파일에 못 쓰면 앞에 저장한 값이 남는다", () => {
  const file = path.join(tempDir("uplink-win-"), "window-state.json");
  writeWindowState(file, good);
  fs.mkdirSync(`${file}.tmp`); // 쓰는 도중에 실패하는 것을 흉내
  writeWindowState(file, { ...good, width: 1000 });
  assert.deepEqual(readWindowState(file), good);
});

test("저장 파일은 새 UI에서만 쓰고, 스모크(자동 확인)에서는 읽지도 쓰지도 않는다", () => {
  const base = { newUi: true, env: {}, argv: ["electron", "."], userData: "u" };
  assert.equal(windowStateFile(base), path.join("u", "window-state.json"));
  assert.equal(windowStateFile({ ...base, newUi: false }), null);
  assert.equal(windowStateFile({ ...base, env: { UPLINK_ADMIN_SMOKE: "out.json" } }), null);
  assert.equal(windowStateFile({ ...base, argv: [...base.argv, "--smoke"] }), null);
});

function fakeWindow() {
  const on: Record<string, () => void> = {};
  const w = {
    maximized: false, minimized: false, destroyed: false, bounds: { x: 1, y: 2, width: 900, height: 700 },
    on: (event: string, fn: () => void) => { on[event] = fn; },
    maximize: () => { w.maximized = true; },
    isMaximized: () => w.maximized,
    isMinimized: () => w.minimized,
    isDestroyed: () => w.destroyed,
    getNormalBounds: () => w.bounds,
  };
  const file = path.join(tempDir("uplink-win-"), "window-state.json");
  return { w: w satisfies KeptWindow, file, fire: (event: string) => on[event]!(), saved: () => readWindowState(file) };
}

test("기억하던 최대화는 다시 최대화해서 연다", () => {
  for (const maximized of [true, false]) {
    const f = fakeWindow();
    keepWindowState(f.w, f.file, maximized);
    assert.equal(f.w.maximized, maximized);
  }
});

test("크기·이동·최대화가 멈춘 0.5초 뒤에 저장한다", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const event of ["resize", "move", "maximize", "unmaximize"]) {
    const f = fakeWindow();
    keepWindowState(f.w, f.file, false);
    f.fire(event);
    t.mock.timers.tick(400);
    f.fire(event); // 움직이는 중에는 미룬다
    t.mock.timers.tick(400);
    assert.equal(f.saved(), null, event);
    t.mock.timers.tick(100);
    assert.deepEqual(f.saved(), { ...f.w.bounds, maximized: false }, event);
  }
});

test("닫을 때는 바로 저장한다. 닫힌 창은 더 건드리지 않는다", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fakeWindow();
  keepWindowState(f.w, f.file, false);
  f.fire("resize");
  f.fire("close");
  assert.deepEqual(f.saved(), { ...f.w.bounds, maximized: false });
  fs.rmSync(f.file);
  t.mock.timers.tick(1000);
  assert.equal(f.saved(), null, "미뤄 둔 저장은 지운다");
  f.fire("resize");
  f.w.destroyed = true;
  t.mock.timers.tick(1000);
  assert.equal(f.saved(), null);
});

test("최소화한 채 닫아도 최대화였던 것을 잊지 않는다", () => {
  const f = fakeWindow();
  keepWindowState(f.w, f.file, true);
  Object.assign(f.w, { minimized: true, maximized: false });
  f.fire("close");
  assert.equal(f.saved()!.maximized, true);
});
