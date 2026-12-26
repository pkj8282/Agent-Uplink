// 우클릭·키보드 메뉴(지우기 1단계, 결정 E2)와 앱 안 확인 창(결정 E4). 글자는 textContent로만 넣는다.
import { el } from "./dom.js";

export interface MenuItem { label: string; danger?: boolean; disabled?: boolean; run?: () => void }

let openMenu: { root: HTMLElement; back: HTMLElement | null; off: () => void } | null = null;

export function closeMenu(refocus = false): void {
  if (!openMenu) return;
  const m = openMenu;
  openMenu = null;
  m.off();
  m.root.remove();
  if (refocus) m.back?.focus();
}

/** (x, y)에 메뉴를 띄운다. 화살표로 옮기고 Enter로 고르며, Esc·바깥 누르기·창 바뀜에 닫힌다. back: 닫을 때 돌아갈 곳. */
export function showMenu(x: number, y: number, items: MenuItem[], back: HTMLElement | null = null): HTMLElement {
  closeMenu();
  const root = el("div", "ctx-menu");
  root.setAttribute("role", "menu");
  const buttons = items.map((it) => {
    const b = el("button", it.danger ? "ctx-item danger" : "ctx-item", it.label);
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.disabled = !!it.disabled;
    b.addEventListener("click", () => { closeMenu(); it.run?.(); });
    root.append(b);
    return b;
  });
  document.body.append(root);
  const r = root.getBoundingClientRect();
  root.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  root.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  const live = () => buttons.filter((b) => !b.disabled);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); closeMenu(true); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const l = live();
    if (!l.length) return;
    const i = l.indexOf(document.activeElement as HTMLButtonElement);
    l[(i + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length].focus();
  };
  const onDown = (e: MouseEvent) => { if (!root.contains(e.target as Node)) closeMenu(); };
  const onAway = () => closeMenu();
  root.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDown, true);
  window.addEventListener("blur", onAway);
  window.addEventListener("resize", onAway);
  openMenu = { root, back, off: () => { document.removeEventListener("mousedown", onDown, true); window.removeEventListener("blur", onAway); window.removeEventListener("resize", onAway); } };
  (live()[0] ?? buttons[0])?.focus();
  return root;
}

/** 글자를 클립보드에 넣는다(안 되면 숨은 칸을 골라 복사). 성공하면 true. */
export async function copyText(text: string): Promise<boolean> {
  try { if ((await window.admin.copyText(text)).ok) return true; } catch { /* 아래로 */ }
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 아래로 */ }
  const t = el("textarea");
  t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
  document.body.append(t); t.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  t.remove();
  return ok;
}

/** 화면 아래에 잠깐 뜨는 알림(복사했습니다 등). 화면 읽기에도 읽힌다. */
export function toast(text: string, ms = 1600): void {
  document.querySelector(".toast")?.remove();
  const t = el("div", "toast", text);
  t.setAttribute("role", "status");
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

/** 메뉴 키나 Shift+F10인가(키보드로 우클릭 메뉴 열기). */
export function isMenuKey(e: KeyboardEvent): boolean {
  return e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
}

/**
 * 앱 안 확인 창. 처음 초점은 "취소"(지우기 같은 되돌리기 어려운 일을 Enter 한 번에 하지 않게). Esc는 취소.
 * lines: 문단들(빈 문자열은 건너뜀). 고르면 true.
 * 관리 잠금 중(body[data-locked])에는 열지 않고 false — 준비하는 사이(Hub 답 대기)에 잠겨도 잠금 화면 위에 뜨지 않게.
 * overLock: 잠금 화면 자신이 여는 창(복구 확인·안내)만.
 */
export function confirmDialog(o: { title: string; lines: string[]; ok: string; cancel?: string; danger?: boolean; overLock?: boolean }): Promise<boolean> {
  if (!o.overLock && "locked" in document.body.dataset) return Promise.resolve(false);
  return new Promise((resolve) => {
    const d = el("dialog", "confirm");
    d.append(el("h2", "confirm-title", o.title));
    for (const l of o.lines) if (l) d.append(el("p", "confirm-line", l));
    const row = el("div", "confirm-actions");
    const cancel = el("button", "btn", o.cancel ?? "");
    cancel.type = "button";
    cancel.hidden = o.cancel === undefined; // 알림 창(닫기만)
    const ok = el("button", o.danger ? "btn danger-fill" : "btn primary", o.ok);
    ok.type = "button";
    row.append(cancel, ok);
    d.append(row);
    let done = false;
    const finish = (v: boolean) => { if (done) return; done = true; d.close(); d.remove(); resolve(v); };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => finish(true));
    d.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
    document.body.append(d);
    d.showModal();
    (o.cancel === undefined ? ok : cancel).focus();
  });
}
