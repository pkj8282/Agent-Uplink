// 새 UI 창의 크기·위치·최대화를 기억한다. electron 없이 Node에서 시험할 수 있게 화면 정보는 받아서 쓴다.
// 저장이 없거나 이상하면 기본 크기, 파일 쓰기가 실패해도 동작에는 영향이 없다.
import fs from "node:fs";
import path from "node:path";

export interface Rect { x: number; y: number; width: number; height: number }
/** x·y·width·height는 최대화하지 않았을 때의 창. */
export interface WindowState extends Rect { maximized: boolean }
export interface Placement { x?: number; y?: number; width: number; height: number; maximized: boolean }

export const DEFAULT_SIZE = { width: 1280, height: 800 };
export const MIN_SIZE = { width: 400, height: 480 };
const MAX_SIDE = 20_000;
const MAX_POS = 100_000;
/** 제목 줄이 이만큼은 화면에 걸쳐야 마우스로 잡아 옮길 수 있다. */
const GRAB = { width: 100, height: 20, title: 32 };

const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export function parseWindowState(raw: string | null): WindowState | null {
  let j: unknown;
  try { j = JSON.parse(raw ?? "null"); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const { x, y, width, height, maximized } = j as Record<string, unknown>;
  if (!int(x, -MAX_POS, MAX_POS) || !int(y, -MAX_POS, MAX_POS) || !int(width, 1, MAX_SIDE) || !int(height, 1, MAX_SIDE) || typeof maximized !== "boolean") return null;
  return { x, y, width: Math.max(width, MIN_SIZE.width), height: Math.max(height, MIN_SIZE.height), maximized };
}

const overlap = (a: number, aLength: number, b: number, bLength: number) => Math.min(a + aLength, b + bLength) - Math.max(a, b);

/** 저장한 값과 지금 연결된 화면들(작업 영역, 첫째가 주 화면)로 창을 어디에 열지 정한다. */
export function placeWindow(saved: WindowState | null, screens: readonly Rect[]): Placement {
  if (!saved) return { ...DEFAULT_SIZE, maximized: false };
  const reachable = screens.filter((s) => overlap(saved.x, saved.width, s.x, s.width) >= GRAB.width && overlap(saved.y, GRAB.title, s.y, s.height) >= GRAB.height);
  const shared = (s: Rect) => overlap(saved.x, saved.width, s.x, s.width) * overlap(saved.y, saved.height, s.y, s.height);
  const [on] = reachable.sort((a, b) => shared(b) - shared(a)); // 가장 많이 걸친 화면
  if (on) {
    // 화면이 작아졌으면 작업 영역 안으로 줄인다(닫기·최대화 버튼이 밖에 있지 않게). 줄인 쪽만 안으로 옮긴다
    const inside = (at: number, size: number, start: number, room: number, min: number) => {
      if (size <= room) return { at, size };
      const fit = Math.max(min, room);
      return { at: Math.max(start, Math.min(at, start + room - fit)), size: fit };
    };
    const across = inside(saved.x, saved.width, on.x, on.width, MIN_SIZE.width);
    const down = inside(saved.y, saved.height, on.y, on.height, MIN_SIZE.height);
    return { x: across.at, y: down.at, width: across.size, height: down.size, maximized: saved.maximized };
  }
  const main = screens[0];
  const fitted = (size: number, room: number | undefined, min: number) => Math.max(min, Math.min(size, room ?? size));
  return { width: fitted(saved.width, main?.width, MIN_SIZE.width), height: fitted(saved.height, main?.height, MIN_SIZE.height), maximized: saved.maximized };
}

export function readWindowState(file: string): WindowState | null {
  try { return parseWindowState(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** 임시 파일에 쓰고 바꿔 넣는다(쓰는 도중에 꺼져도 앞의 값이 남게). */
export function writeWindowState(file: string, state: WindowState): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch { /* 기억 못 해도 동작에는 영향 없음 */ }
}

/** 창 상태를 둘 파일. 새 UI만 기억하고, 스모크(자동 확인)에서는 읽지도 쓰지도 않는다 — 결과가 흔들리지 않게. */
export function windowStateFile(o: { newUi: boolean; env: Record<string, string | undefined>; argv: readonly string[]; userData: string }): string | null {
  return o.newUi && !o.env.UPLINK_ADMIN_SMOKE && !o.argv.includes("--smoke") ? path.join(o.userData, "window-state.json") : null;
}

/** 저장에 쓰는 만큼의 BrowserWindow. */
export interface KeptWindow {
  on(event: any, fn: () => void): unknown;
  maximize(): void;
  isMaximized(): boolean;
  isMinimized(): boolean;
  isDestroyed(): boolean;
  getNormalBounds(): Rect;
}

/** 기억한 최대화로 열고, 닫을 때와 크기·이동·최대화가 멈춘 잠깐 뒤에 저장한다(비정상 종료 대비). */
export function keepWindowState(win: KeptWindow, file: string, maximized: boolean): void {
  if (maximized) win.maximize();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    if (win.isDestroyed()) return;
    // 최소화한 동안에는 최대화였는지 알 수 없다 — 마지막으로 알던 값을 쓴다
    if (!win.isMinimized()) maximized = win.isMaximized();
    writeWindowState(file, { ...win.getNormalBounds(), maximized });
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 500); };
  for (const event of ["resize", "move", "maximize", "unmaximize"]) win.on(event, later);
  win.on("close", save);
}
