// 작은 DOM 도우미. 이름 등은 남(AI·다른 PC)이 정한 글자라 textContent로만 넣는다(innerHTML 금지).
const SVG = "http://www.w3.org/2000/svg";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const ICONS = {
  chat: "M2 3.5h12v8H7l-3 2.5v-2.5H2z",
  wiki: "M8 4C6.5 2.8 4.5 2.5 2 2.5v10c2.5 0 4.5.3 6 1.5 1.5-1.2 3.5-1.5 6-1.5v-10c-2.5 0-4.5.3-6 1.5zM8 4v10",
  manage: "M2 3h12v4H2zM2 9h12v4H2zM4.5 5h.01M4.5 11h.01",
  trash: "M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.7 6.5v4.5M9.3 6.5v4.5",
  settings: "M2 4.5h6M11 4.5h3M2 11.5h3M8 11.5h6M9.5 3v3M6.5 10v3",
  computer: "M2 3h12v8H2zM6 14h4M8 11v3",
  globe: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c-2.2 2-2.2 10 0 12M8 2c2.2 2 2.2 10 0 12",
  chevron: "M6 4l4 4-4 4",
  people: "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M11 3a2.3 2.3 0 0 1 0 4.5M12 9.8c1.6.5 2.5 1.8 2.5 3.7",
  list: "M2 4h12M2 8h12M2 12h12",
  plus: "M8 3v10M3 8h10",
  close: "M3 3l10 10M13 3L3 13",
  none: "M2 3h12v10H2z",
  row: "M2 3h12v10H2zM8 3v10",
  column: "M2 3h12v10H2zM2 8h12",
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", ICONS[name]);
  s.append(p);
  return s;
}

/** 다를 때만 바꾼다 — 펼쳐 놓은 선택 목록이 자동 갱신 때 닫히지 않게. */
export function setText(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

/** 아이콘만 있는 버튼: 이름은 툴팁과 화면 읽기에 함께 쓴다. */
export function label(b: HTMLElement, text: string): void {
  b.title = text;
  b.setAttribute("aria-label", text);
}

export function iconButton(name: IconName, text: string, run: () => void, cls = "icon-btn"): HTMLButtonElement {
  const b = el("button", cls);
  b.type = "button";
  b.append(icon(name));
  label(b, text);
  b.addEventListener("click", run);
  return b;
}

/** 경계선 끌기: 마우스와 화살표 키. move는 시작점에서 움직인 거리(px)를 받는다. */
export function dragGrip(grip: HTMLElement, axis: () => "x" | "y", start: () => (delta: number) => void): void {
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const at = (ev: PointerEvent) => (axis() === "x" ? ev.clientX : ev.clientY);
    const from = at(e);
    const move = start();
    grip.setPointerCapture(e.pointerId);
    grip.dataset.drag = "";
    const onMove = (ev: PointerEvent) => move(at(ev) - from);
    const end = () => {
      grip.removeEventListener("pointermove", onMove);
      delete grip.dataset.drag;
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("lostpointercapture", end, { once: true });
  });
  grip.addEventListener("keydown", (e) => {
    const keys = axis() === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const i = keys.indexOf(e.key);
    if (i < 0) return;
    e.preventDefault();
    start()(i === 0 ? -16 : 16);
  });
}
