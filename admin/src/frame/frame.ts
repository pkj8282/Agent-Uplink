// 새 UI 틀을 그린다. 무엇을 보일지는 layout.ts·model.ts·lists.ts가 정하고, 여기서는 DOM에 옮기기만 한다.
import { PICKER } from "../messages.js";
import { getLang, setLang, tr } from "../renderer/lang.js";
import { LatestOnly, unseenCount } from "../renderer/view.js";
import type { Lang } from "../i18n.js";
import type { AdminApi } from "../types.js";
import { dragGrip, el, icon, iconButton, label, setText } from "./dom.js";
import { chatName, connectedPcs, navGroups, peopleGroups, SCREEN_KEY, tabTitle, type ChatItem, type DeleteTarget, type NavArea } from "./lists.js";
import { copyText, isMenuKey, showMenu, toast, type MenuItem } from "./menu.js";
import { runDelete } from "./deleteFlow.js";
import { MANAGE_TAB_KEY, SECURITY_SEEN_EVENT } from "./manageScreen.js";
import { startLock } from "./lockScreen.js";
import { BOTTOM_HEIGHT, fit, ICON_WIDTH, PANE_MIN_HEIGHT, PANE_MIN_WIDTH, paneSplit, ratioAt, SIDE_MIN, SIDE_PANE_MIN, SIDE_TOP_HEIGHT, sideBodyHeight, sideDragMax, type Fit, type FitInput, type SideId, type Split } from "./layout.js";
import {
  activeTab, addTab, closeTab, featuresInBottom, focusPane, openScreen, parseFrame, resetFrame, SCREENS, selectTab, serializeFrame,
  setBars, setPaneScreen, setRatio, setSplit, type FrameState, type PaneState, type ScreenId, type SideContent, type SideState,
} from "./model.js";
import { createHubNotice, createScreen, type HubData, type Screen, type ScreenContext } from "./screens.js";

declare global {
  interface Window { admin: AdminApi }
}

const STORE_KEY = "agent-uplink.frame";
const SEEN_KEY = "agent-uplink.securitySeen"; // 지금 관리 앱의 보안 화면과 같은 열쇠
const REFRESH_MS = 5000;
const FEATURES = ["chat", "wiki", "manage", "trash"] as const satisfies readonly ScreenId[];

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const readStore = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };

let state: FrameState = parseFrame(readStore(STORE_KEY));
let hub: HubData = { state: "loading", detail: "", snapshot: null, conn: null };
let port = 0;
let drawerOpen = false;
const AI_DM_FOLD_KEY = "agent-uplink.frame.aiDmFolded";
const AI_DELETE_SEEN_KEY = "agent-uplink.frame.aiDeleteSeen";
let aiDmFolded = readStore(AI_DM_FOLD_KEY) === "1";
let dmError = "";

function apply(next: FrameState): void {
  if (next === state) return;
  state = next;
  try { localStorage.setItem(STORE_KEY, serializeFrame(state)); } catch { /* 기억 못 해도 동작에는 영향 없음 */ }
  render();
}

function fitInput(): FitInput {
  const { side1, side2, bottom } = state.bars;
  const input = { width: window.innerWidth, height: window.innerHeight, split: activeTab(state).split, side1, side2, bottom };
  // 기능 버튼이 하단 바로 가야 하면 꺼 둔 하단 바도 보인다(사이드 바가 보이는지는 폭으로만 정해진다)
  return { ...input, bottom: bottom || featuresInBottom(state.bars, fit(input)) };
}

/** 사이드 바에 실제로 그릴 내용: 버튼 자리가 하단 바면 사이드 바에는 버튼이 없다. */
const shownParts = (parts: SideContent[]): SideContent[] => (state.bars.featureBar === "bottom" ? parts.filter((p) => p !== "features") : parts);
/** 사이드 바의 칸들(나누지 않았으면 하나). */
const halvesOf = (s: SideState): SideContent[][] => (s.split.on ? [s.parts, s.split.parts] : [s.parts]).map(shownParts);
/** 서랍과 아이콘만일 때는 나누지 않은 것처럼 잇는다(H3). 창을 넓히면 나눈 모습으로 돌아온다. */
const joinedParts = (s: SideState): SideContent[] => [...new Set(halvesOf(s).flat())];

const ctx: ScreenContext = {
  hub: () => hub,
  bars: () => state.bars,
  autoHidden: (side) => { const f = fit(fitInput()); return state.bars[side].show && (side === "side1" ? f.side1 === "hidden" : !f.side2); },
  setBars: (patch) => apply(setBars(state, patch)),
  resetLayout: () => apply(resetFrame(state)),
  setLanguage: async (lang) => {
    const r = await window.admin.setLanguage(lang);
    useLanguage(lang);
    render();
    return r.ok ? null : r.error;
  },
  refresh: () => refresh(),
};

function useLanguage(lang: Lang): void {
  setLang(lang);
  document.documentElement.lang = lang;
  document.title = tr("fr_window_title");
}

// ───── 바뀐 때만 다시 그리기(포커스와 스크롤을 지킨다) ─────

const drawn = new WeakMap<HTMLElement, string>();

function redraw(box: HTMLElement, signature: unknown, build: () => Node[]): void {
  const sig = JSON.stringify([getLang(), signature]);
  if (drawn.get(box) === sig) return;
  drawn.set(box, sig);
  const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  const bodies = () => [...box.querySelectorAll<HTMLElement>(".side-body")];
  const scrolls = bodies().map((b) => b.scrollTop);
  // 나눈 사이드 바는 두 칸에 같은 열쇠가 있을 수 있다 — 초점이 있던 칸에서 먼저 찾는다
  const half = bodies().findIndex((b) => b.contains(document.activeElement));
  box.replaceChildren(...build());
  bodies().forEach((b, i) => { b.scrollTop = scrolls[i] ?? 0; });
  if (focused !== undefined) {
    const found = (root: HTMLElement | undefined) => [...(root?.querySelectorAll<HTMLElement>("[data-key]") ?? [])].find((e) => e.dataset.key === focused);
    (found(bodies()[half]) ?? found(box))?.focus();
  }
}

// ───── 사이드 바 ─────

function activePane(): PaneState {
  const t = activeTab(state);
  return t.panes[t.active];
}

function open(screen: ScreenId, chat?: string): void {
  drawerOpen = false;
  apply(openScreen(state, screen, chat));
  render(); // 같은 화면을 다시 골라도 서랍은 닫는다
}

const AREA_HEAD = { local: ["computer", "sub_local"], dm: ["people", "fr_dm_section"], multi: ["globe", "sub_multi"] } as const;
/** 영역 머리글: 로컬·DM·다중 연결이 같은 모양(구분선 + 아이콘 + 굵은 글자, 주인 의견 12-22). */
function areaTitle(a: NavArea): HTMLElement {
  const h = el("div", "area");
  h.append(icon(AREA_HEAD[a][0]), el("span", undefined, tr(AREA_HEAD[a][1])));
  return h;
}

function featuresContent(): Node[] {
  const pane = activePane();
  const features = el("nav", "features");
  for (const id of FEATURES) {
    const b = el("button", "item");
    b.type = "button";
    b.dataset.key = id;
    b.append(icon(id), el("span", undefined, tr(SCREEN_KEY[id])));
    if (pane.screen === id) b.setAttribute("aria-current", "page");
    b.addEventListener("click", () => open(id));
    features.append(b);
  }
  return [features];
}

function listsContent(): Node[] {
  const pane = activePane();
  const out: Node[] = [];
  if (!hub.snapshot) return out;
  for (const g of navGroups(hub.snapshot, hub.conn)) {
    out.push(areaTitle(g.area));
    for (const s of g.sections) {
      if (s.dm === "ai") {
        // AI끼리 DM: 보기 전용, 접을 수 있다(D3)
        const t = el("button", "section fold");
        t.type = "button";
        t.dataset.key = "fold-ai-dm";
        t.setAttribute("aria-expanded", String(!aiDmFolded));
        label(t, tr("fr_dm_fold"));
        t.append(icon("chevron"), el("span", undefined, s.title));
        t.addEventListener("click", () => {
          aiDmFolded = !aiDmFolded;
          try { localStorage.setItem(AI_DM_FOLD_KEY, aiDmFolded ? "1" : "0"); } catch { /* 기억 못 해도 됨 */ }
          render();
        });
        out.push(t);
        if (aiDmFolded) continue;
      } else if (s.del) {
        // 서버 이름 옆 지우기 버튼(결정 E3: 마우스를 올리거나 초점일 때 보임). 우클릭도 같은 지우기
        const head = el("div", "section server-head");
        const del = s.del;
        const b = iconButton("trash", tr("fr_delete_server_named", { name: s.title }), () => void removeTarget(del, b), "icon-btn section-del");
        b.dataset.key = `del-${del.id}`;
        head.append(el("span", undefined, s.title), b);
        head.addEventListener("contextmenu", (e) => { e.preventDefault(); itemMenu({ key: "", label: s.title, del, ...(s.copyId ? { copyId: s.copyId } : {}) }, e.clientX, e.clientY, b); });
        out.push(head);
      } else if (s.title) {
        const t = el("div", "section", s.title);
        // 다른 PC 서버 이름: 지우기는 없고 ID 복사만
        if (s.kind === "server" && s.copyId) {
          const id = s.copyId;
          t.addEventListener("contextmenu", (e) => { e.preventDefault(); itemMenu({ key: "", label: s.title, keep: "remote", copyId: id }, e.clientX, e.clientY, t); });
        }
        out.push(t);
      }
      if (s.dm === "mine" && s.items.length === 0) out.push(el("div", "section-hint", tr("fr_dm_mine_empty")));
      for (const i of s.items) {
        const b = el("button", "item");
        b.type = "button";
        b.dataset.key = i.key;
        b.title = i.label;
        b.append(el("span", undefined, s.kind === "server" ? `# ${i.label}` : i.label));
        if (i.unread) {
          // 사람이 안 읽은 AI 글 수(사용자 DM, 3단계). 긴급 요청이 있으면 주황
          const n = el("span", i.request ? "badge request" : "badge", i.unread >= 100 ? "99+" : String(i.unread));
          b.title = `${i.label} · ${tr(i.request ? "fr_unread_request" : "fr_unread", { count: i.unread })}`;
          n.setAttribute("aria-label", b.title);
          b.append(n);
          b.classList.add("unread");
        }
        if (pane.screen === "chat" && pane.chat === i.key) b.setAttribute("aria-current", "true");
        b.addEventListener("click", () => open("chat", i.key));
        // 우클릭·메뉴 키·Shift+F10 → 지우기 메뉴(결정 E2)
        b.addEventListener("contextmenu", (e) => { e.preventDefault(); itemMenu(i, e.clientX, e.clientY, b); });
        b.addEventListener("keydown", (e) => { if (isMenuKey(e)) { e.preventDefault(); const r = b.getBoundingClientRect(); itemMenu(i, r.left + 16, r.bottom, b); } });
        out.push(b);
      }
    }
  }
  return out;
}

function peopleContent(): Node[] {
  if (!hub.snapshot) return [];
  const pane = activePane();
  const key = pane.screen === "chat" ? pane.chat : null;
  const out: Node[] = [el("div", "section", chatName(key, hub.snapshot, hub.conn) ?? tr("fr_people_all"))];
  if (dmError) out.push(el("div", "section-hint error", dmError));
  const groups = peopleGroups(key, hub.snapshot, hub.conn);
  if (groups.length === 0) out.push(el("div", "section", tr("fr_people_none")));
  for (const g of groups) {
    out.push(areaTitle(g.area));
    for (const p of g.people) {
      const row = el("div", "item");
      const dot = el("span", "dot");
      dot.dataset.online = String(p.online);
      const status = tr(p.online === null ? "fr_unknown" : p.online ? "peer_online" : "fr_offline");
      row.title = `${p.name} · ${status}`;
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", status);
      row.append(dot, el("span", undefined, p.name));
      if (p.uuid) {
        // 이 PC의 AI에게 DM 걸기(사용자 DM 2단계, D1). 이미 있으면 그 DM을 연다.
        const uuid = p.uuid;
        const b = iconButton("chat", tr("fr_dm_open", { name: p.name }), () => void openUserDm(uuid), "icon-btn dm-btn");
        b.dataset.key = `dm-${uuid}`;
        row.append(b);
      }
      out.push(row);
    }
  }
  return out;
}

function itemMenu(i: ChatItem, x: number, y: number, back: HTMLElement): void {
  // ID 복사는 로비·다른 PC 것에서도 된다(지우기만 흐리게). id는 평소에 안 보이고, 같은 이름을 구별할 때 쓴다
  const items: MenuItem[] = [
    { label: tr("fr_menu_copy_id"), disabled: !i.copyId, run: () => void copyIdFlow(i.copyId!, back) },
    i.del
      ? { label: tr("fr_menu_delete"), danger: true, run: () => void removeTarget(i.del!, back) }
      : { label: tr(i.keep === "lobby" ? "fr_menu_keep_lobby" : "fr_menu_keep_remote"), disabled: true },
  ];
  showMenu(x, y, items, back);
}

async function copyIdFlow(id: string, back: HTMLElement | null): Promise<void> {
  toast(tr(await copyText(id) ? "fr_copied" : "fr_copy_failed"));
  back?.focus();
}

async function removeTarget(t: DeleteTarget, back: HTMLElement | null): Promise<void> {
  await runDelete(t, { snapshot: () => hub.snapshot, refresh }, back);
}

async function openUserDm(uuid: string): Promise<void> {
  const r = await window.admin.openDm(uuid);
  dmError = r.ok ? "" : r.error;
  if (r.ok) {
    await refresh(); // 새 DM이 목록에 들어온 뒤 연다
    open("chat", `l:${r.data.channelId}`);
  } else render();
}

const sideSignature = (halves: SideContent[][]) => [halves, aiDmFolded, dmError, state.bars.sideTops, activePane().screen, activePane().chat, hub.snapshot && [hub.snapshot.servers, hub.snapshot.accounts, hub.snapshot.dms, hub.snapshot.memberships, hub.snapshot.userDmUnread], hub.conn];

const CONTENT: Record<SideContent, () => Node[]> = { features: featuresContent, lists: listsContent, people: peopleContent };

/** 나눈 사이드 바는 칸마다 스크롤한다. */
function fullSide(halves: SideContent[][], top: boolean): Node[] {
  const bodies = halves.map((parts, i) => {
    const body = el("div", halves.length > 1 ? `side-body ${i === 0 ? "first" : "second"}` : "side-body");
    body.append(...parts.flatMap((p) => CONTENT[p]()));
    if (halves.length > 1 && parts.length === 0) body.append(el("div", "section-hint", tr("fr_side_half_empty")));
    return body;
  });
  const title = halves[0].length === 1 && halves[0][0] === "people" ? tr("fr_people") : "Agent-Uplink";
  return [...(top ? [el("div", "side-top", title)] : []), ...bodies];
}

/** 위 칸의 높이를 정하고 경계선을 그 자리에 놓는다. 경계선은 다시 그리지 않아서 끄는 동안 남는다. */
function placeSideSplit(id: SideId, box: HTMLElement, show: boolean): void {
  const grip = byId(id === "side1" ? "split1" : "split2");
  grip.hidden = !show;
  if (!show) return;
  const { sideTops } = state.bars;
  const first = paneSplit(sideBodyHeight(window.innerHeight, fitInput().bottom, sideTops), SIDE_PANE_MIN, state.bars[id].split.ratio);
  box.style.setProperty("--half", `${first}px`);
  grip.style.top = `${(sideTops ? SIDE_TOP_HEIGHT : 0) + first - 3}px`;
  label(grip, tr("fr_side_split_resize", { name: tr(id === "side1" ? "fr_side1" : "fr_side2") }));
}

function openDrawer(): void {
  drawerOpen = !drawerOpen;
  render();
  if (drawerOpen) byId("drawer").querySelector<HTMLElement>("button")?.focus();
}

function iconSide(parts: SideContent[]): Node[] {
  const out: Node[] = [];
  if (parts.includes("lists") || parts.includes("people")) {
    const listButton = iconButton(parts.includes("lists") ? "list" : "people", tr("fr_open_list"), openDrawer);
    listButton.dataset.key = "drawer";
    out.push(listButton);
  }
  if (!parts.includes("features")) return out;
  return [...out, ...FEATURES.map((id) => {
    const b = iconButton(id, tr(SCREEN_KEY[id]), () => open(id));
    b.dataset.key = id;
    b.setAttribute("aria-pressed", String(activePane().screen === id));
    return b;
  })];
}

function renderSides(f: Fit): void {
  const { side1, side2, sideTops } = state.bars;
  const one = byId("side1");
  one.hidden = f.side1 === "hidden" || f.side1 === "off";
  one.classList.toggle("icons", f.side1 === "icons");
  one.setAttribute("aria-label", tr("fr_side1"));
  if (!one.hidden) redraw(one, [f.side1, ...sideSignature(halvesOf(side1))], () => (f.side1 === "icons" ? iconSide(joinedParts(side1)) : fullSide(halvesOf(side1), sideTops)));
  placeSideSplit("side1", one, f.side1 === "full" && side1.split.on);
  const two = byId("side2");
  two.hidden = !f.side2;
  two.setAttribute("aria-label", tr("fr_side2"));
  if (f.side2) redraw(two, sideSignature(halvesOf(side2)), () => fullSide(halvesOf(side2), sideTops));
  placeSideSplit("side2", two, f.side2 && side2.split.on);

  if (f.side1 === "full" || f.side1 === "off") drawerOpen = false;
  const drawer = byId("drawer");
  drawer.hidden = !drawerOpen;
  drawer.style.width = `${Math.min(side1.width, window.innerWidth - 40)}px`;
  drawer.style.left = f.side1 === "icons" ? `${ICON_WIDTH}px` : "0";
  drawer.style.top = f.side1 === "icons" ? "0" : "40px";
  if (drawerOpen) redraw(drawer, sideSignature(halvesOf(side1)), () => fullSide([joinedParts(side1)], false));
  const btn = byId("drawer-btn");
  btn.hidden = f.side1 !== "hidden";
  btn.setAttribute("aria-expanded", String(drawerOpen));
}

// ───── 상단·하단 바 ─────

function renderTop(): void {
  const tabs = byId("tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", tr("fr_tabs"));
  const names = state.tabs.map((t) => ({ id: t.id, name: tabTitle(t, hub.snapshot, hub.conn) }));
  redraw(tabs, [names, state.activeTab], () => names.map(({ id, name }) => {
    const on = id === state.activeTab;
    const tab = el("div", "tab");
    if (on) tab.dataset.on = "";
    const b = el("button", "tab-name", name);
    b.type = "button";
    b.title = name;
    b.dataset.key = `tab${id}`;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(on));
    b.addEventListener("click", () => apply(selectTab(state, id)));
    tab.append(b, iconButton("close", tr("fr_close_tab", { name }), () => apply(closeTab(state, id)), "tab-close"));
    return tab;
  }));
  // 쓰던 탭이 늘 보이게: 탭을 바꿨을 때뿐 아니라 창이 좁아져 탭 줄이 짧아졌을 때도. 그 밖에는 사용자가 넘겨 본 위치를 지킨다
  const shown = `${state.activeTab}/${state.tabs.length}/${tabs.clientWidth}`;
  if (tabs.dataset.shown !== shown) { tabs.dataset.shown = shown; tabs.querySelector("[data-on]")?.scrollIntoView({ inline: "nearest" }); }

  const split = byId("split");
  split.setAttribute("aria-label", tr("fr_split"));
  const now = activeTab(state).split;
  redraw(split, now, () => (["none", "row", "column"] as const satisfies readonly Split[]).map((s) => {
    const b = iconButton(s, tr(`fr_split_${s}`), () => apply(setSplit(state, s)));
    b.dataset.key = s;
    b.setAttribute("aria-pressed", String(now === s));
    return b;
  }));
  label(byId("new-tab"), tr("fr_new_tab"));
  label(byId("settings-btn"), tr("fr_settings"));
  label(byId("drawer-btn"), tr("fr_open_list"));
}

function featureButtons(): HTMLElement {
  const nav = el("nav", "bottom-features");
  nav.append(...FEATURES.map((id) => {
    const b = iconButton(id, tr(SCREEN_KEY[id]), () => open(id));
    b.dataset.key = id;
    b.setAttribute("aria-pressed", String(activePane().screen === id));
    return b;
  }));
  return nav;
}

function renderBottom(): void {
  const box = byId("bottom");
  const input = fitInput();
  box.hidden = !input.bottom;
  const inBottom = featuresInBottom(state.bars, fit(input));
  const features = () => (inBottom ? [featureButtons()] : []);
  const seen = Number(readStore(SEEN_KEY)) || 0;
  const pcs = connectedPcs(hub.conn);
  const news = unseenCount(hub.snapshot?.findings, seen);
  const aiSeen = Number(readStore(AI_DELETE_SEEN_KEY)) || 0;
  const aiNew = (hub.snapshot?.aiDeletes ?? []).filter((t) => t > aiSeen);
  redraw(box, [hub.state, port, pcs, news, aiNew.length, inBottom, activePane().screen], () => {
    const status = el("span", hub.state === "on" ? "hub ok" : hub.state === "loading" ? "hub" : "hub bad",
      hub.state === "on" ? tr("fr_hub_on", { port }) : tr(hub.state === "off" ? "fr_hub_off" : hub.state === "error" ? "fr_hub_error" : "fr_hub_loading"));
    if (hub.state !== "on") return [...features(), status];
    // 새 보안 기록 수를 누르면 관리 ▸ 보안으로(지우기 2단계)
    const sec = el("button", news > 0 ? "bottom-link warn" : "bottom-link", tr("fr_security_new", { n: news }));
    sec.type = "button";
    sec.dataset.key = "open-security";
    sec.addEventListener("click", () => { try { localStorage.setItem(MANAGE_TAB_KEY, "security"); } catch { /* 기억 못 해도 됨 */ } open("manage"); document.querySelectorAll(".screen.manage").forEach((r) => r.dispatchEvent(new CustomEvent("manage-tab", { detail: "security" }))); });
    // AI가 지운 것(item 12): 본 뒤로 새로 지운 수, 있을 때만 — 누르면 휴지통
    const out: Node[] = [...features(), status, el("span", undefined, tr("fr_pcs", { n: pcs })), sec];
    if (aiNew.length > 0) {
      const ai = el("button", "bottom-link warn", tr("fr_ai_deleted_new", { n: aiNew.length }));
      ai.type = "button";
      ai.dataset.key = "open-ai-deletes";
      ai.addEventListener("click", () => { try { localStorage.setItem(AI_DELETE_SEEN_KEY, String(Math.max(...aiNew))); } catch { /* 표시만 영향 */ } open("trash"); render(); });
      out.push(ai);
    }
    return out;
  });
}

// ───── 탭과 칸 ─────

interface PaneView { root: HTMLElement; select: HTMLSelectElement; sub: HTMLElement; switcher: HTMLElement; screens: Map<ScreenId, Screen>; hubNotice: Screen | null }
interface TabView { root: HTMLElement; grip: HTMLElement; panes: Map<number, PaneView> }
const tabViews = new Map<number, TabView>();

const paneIndex = (id: number): 0 | 1 => (activeTab(state).panes[1]?.id === id ? 1 : 0);

function createPane(id: number): PaneView {
  const root = el("section", "pane");
  const head = el("div", "pane-head");
  const select = el("select");
  for (const s of SCREENS) select.append(new Option("", s));
  select.addEventListener("change", () => apply(setPaneScreen(state, paneIndex(id), select.value as ScreenId)));
  const sub = el("span", "pane-sub");
  const switcher = el("div", "pane-switch");
  head.append(select, sub, switcher);
  root.append(head);
  const use = () => apply(focusPane(state, paneIndex(id)));
  root.addEventListener("pointerdown", use);
  root.addEventListener("focusin", use);
  return { root, select, sub, switcher, screens: new Map(), hubNotice: null };
}

function createTab(): TabView {
  const root = el("div", "tab-body");
  const grip = el("div", "grip");
  grip.setAttribute("role", "separator");
  grip.tabIndex = 0;
  const isRow = () => activeTab(state).split === "row";
  dragGrip(grip, () => (isRow() ? "x" : "y"), () => {
    const f = fit(fitInput());
    const [total, min] = isRow() ? [f.mainWidth, PANE_MIN_WIDTH] : [f.mainHeight, PANE_MIN_HEIGHT];
    const from = paneSplit(total, min, activeTab(state).ratio);
    return (delta) => apply(setRatio(state, ratioAt(from + delta, total, min)));
  });
  root.append(grip);
  byId("main").append(root);
  return { root, grip, panes: new Map() };
}

function renderPane(v: PaneView, p: PaneState, index: number, one: boolean): void {
  const blocked = (hub.state === "off" || hub.state === "error") && p.screen !== "settings";
  let screen = v.screens.get(p.screen);
  if (!screen) {
    screen = createScreen(p.screen, ctx);
    v.screens.set(p.screen, screen);
    v.root.append(screen.root);
  }
  if (blocked && !v.hubNotice) {
    v.hubNotice = createHubNotice(ctx, refresh);
    v.root.append(v.hubNotice.root);
  }
  // 다른 화면은 지우지 않고 가린다 — 쓰던 글과 보던 위치가 남는다
  for (const [id, s] of v.screens) s.root.hidden = blocked || id !== p.screen;
  if (v.hubNotice) v.hubNotice.root.hidden = !blocked;
  (blocked ? v.hubNotice! : screen).update(p);

  for (const o of v.select.options) setText(o, tr(SCREEN_KEY[o.value as ScreenId]));
  if (v.select.value !== p.screen) v.select.value = p.screen;
  v.select.setAttribute("aria-label", tr("fr_pane_screen", { n: index + 1 }));
  v.sub.textContent = p.screen === "chat" ? chatName(p.chat, hub.snapshot, hub.conn) ?? "" : "";
  v.switcher.hidden = !one;
  redraw(v.switcher, [one, index], () => ([0, 1] as const).map((i) => {
    const b = el("button", undefined, String(i + 1));
    b.type = "button";
    label(b, tr("fr_pane_show", { n: i + 1 }));
    b.setAttribute("aria-pressed", String(i === index));
    b.addEventListener("click", () => {
      apply(focusPane(state, i));
      byId("main").querySelector<HTMLElement>(`.tab-body:not([hidden]) .pane:not([hidden]) .pane-switch button:nth-child(${i + 1})`)?.focus();
    });
    return b;
  }));
}

function renderTabs(f: Fit): void {
  for (const [id, v] of tabViews) if (!state.tabs.some((t) => t.id === id)) { v.root.remove(); tabViews.delete(id); }
  const tab = activeTab(state);
  if (!tabViews.has(tab.id)) tabViews.set(tab.id, createTab());
  for (const [id, v] of tabViews) v.root.hidden = id !== tab.id;
  const view = tabViews.get(tab.id)!;
  const both = tab.split !== "none" && f.panes === "both";
  view.root.dataset.split = tab.split;
  view.root.toggleAttribute("data-both", both);

  for (const [id, v] of view.panes) if (!tab.panes.some((p) => p.id === id)) { v.root.remove(); view.panes.delete(id); }
  const row = tab.split === "row";
  const first = row ? paneSplit(f.mainWidth, PANE_MIN_WIDTH, tab.ratio) : paneSplit(f.mainHeight, PANE_MIN_HEIGHT, tab.ratio);
  tab.panes.forEach((p, i) => {
    let v = view.panes.get(p.id);
    if (!v) { v = createPane(p.id); view.panes.set(p.id, v); view.root.append(v.root); }
    v.root.hidden = tab.split !== "none" && !both && i !== tab.active;
    v.root.classList.toggle("sized", both && i === 0);
    v.root.classList.toggle("second", both && i === 1);
    v.root.toggleAttribute("data-active", i === tab.active);
    v.root.style.setProperty("--first", `${first}px`);
    renderPane(v, p, i, tab.split !== "none" && !both);
  });
  const g = view.grip;
  g.hidden = !both;
  g.className = `grip ${row ? "col" : "row"}`;
  g.setAttribute("aria-orientation", row ? "vertical" : "horizontal");
  label(g, tr("fr_divider"));
  Object.assign(g.style, row
    ? { left: `${first - 3}px`, right: "", top: "0", bottom: "0" }
    : { top: `${first - 3}px`, bottom: "", left: "0", right: "0" });
}

// ───── 전체 ─────

function render(): void {
  const f = fit(fitInput());
  const { side1, side2 } = state.bars;
  const bottom = fitInput().bottom;
  const frame = byId("frame");
  frame.dataset.stage = String(f.stage);
  frame.style.setProperty("--s1", `${f.side1 === "full" ? side1.width : f.side1 === "icons" ? ICON_WIDTH : 0}px`);
  frame.style.setProperty("--s2", `${f.side2 ? side2.width : 0}px`);
  frame.style.setProperty("--bottom", `${bottom ? BOTTOM_HEIGHT : 0}px`);
  byId("grip1").hidden = f.side1 !== "full";
  byId("grip2").hidden = !f.side2;
  label(byId("grip1"), tr("fr_side_resize", { name: tr("fr_side1") }));
  label(byId("grip2"), tr("fr_side_resize", { name: tr("fr_side2") }));
  renderSides(f);
  renderTop();
  renderBottom();
  renderTabs(f);
}

function setupGrip(id: SideId, sign: 1 | -1): void {
  dragGrip(byId(id === "side1" ? "grip1" : "grip2"), () => "x", () => {
    const from = state.bars[id].width;
    const max = sideDragMax(id, fitInput());
    return (delta) => apply(setBars(state, { [id]: { ...state.bars[id], width: Math.round(Math.min(Math.max(from + delta * sign, SIDE_MIN), max)) } }));
  });
}

function setupSideSplit(id: SideId): void {
  dragGrip(byId(id === "side1" ? "split1" : "split2"), () => "y", () => {
    const total = sideBodyHeight(window.innerHeight, fitInput().bottom, state.bars.sideTops);
    const from = paneSplit(total, SIDE_PANE_MIN, state.bars[id].split.ratio);
    return (delta) => {
      const s = state.bars[id];
      apply(setBars(state, { [id]: { ...s, split: { ...s.split, ratio: ratioAt(from + delta, total, SIDE_PANE_MIN) } } }));
    };
  });
}

const seq = new LatestOnly();
async function refresh(): Promise<void> {
  const t = seq.begin();
  // 휴지통 목록은 휴지통 화면이 보일 때만(최적화: 항목마다 파일을 읽는 비용)
  const withTrash = activeTab(state).panes.some((p) => p.screen === "trash");
  const [s, c] = await Promise.all([window.admin.snapshot({ withTrash }), window.admin.connStatus()]);
  if (!seq.isLatest(t)) return;
  const next: HubData = s.ok
    ? { state: "on", detail: "", snapshot: s.data, conn: c.ok ? c.data : null }
    : { state: s.hubDown ? "off" : "error", detail: s.error, snapshot: null, conn: null };
  if (JSON.stringify(next) === JSON.stringify(hub)) return;
  hub = next;
  render();
}

/** 끝난 뒤에 다음을 예약한다(느린 응답이 겹치지 않게). 창이 보이지 않으면 쉰다. */
window.addEventListener(SECURITY_SEEN_EVENT, () => render());

async function poll(): Promise<void> {
  if (!document.hidden) await refresh();
  setTimeout(() => void poll(), REFRESH_MS);
}

/** 첫 실행: 언어를 고를 때까지 틀을 보이지 않는다. */
function pickLanguage(): Promise<void> {
  return new Promise((resolve) => {
    const box = byId("picker");
    const buttons = el("div");
    for (const l of ["ko", "en"] as const) {
      const b = el("button", "btn", PICKER[l]);
      b.type = "button";
      b.addEventListener("click", async () => {
        useLanguage(l);
        await window.admin.setLanguage(l); // 저장에 실패하면 다음 실행 때 다시 묻는다
        box.hidden = true;
        byId("frame").hidden = false;
        resolve();
      }, { once: true });
      buttons.append(b);
    }
    box.replaceChildren(el("p", undefined, PICKER.title), buttons);
    box.hidden = false;
    byId("frame").hidden = true;
  });
}

function setup(): void {
  byId("drawer-btn").append(icon("list"));
  byId("new-tab").append(icon("plus"));
  byId("settings-btn").append(icon("settings"));
  byId("drawer-btn").addEventListener("click", openDrawer);
  byId("new-tab").addEventListener("click", () => apply(addTab(state)));
  byId("settings-btn").addEventListener("click", () => open("settings"));
  byId("tabs").addEventListener("wheel", (e) => { byId("tabs").scrollLeft += e.deltaY; }, { passive: true });
  setupGrip("side1", 1);
  setupGrip("side2", -1);
  setupSideSplit("side1");
  setupSideSplit("side2");
  window.addEventListener("resize", render);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  const closeDrawer = () => { if (drawerOpen) { drawerOpen = false; render(); } };
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (!byId("drawer").contains(t) && !t.closest('#drawer-btn, [data-key="drawer"]')) closeDrawer();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
}

async function boot(): Promise<void> {
  const [info, lang] = await Promise.all([window.admin.hubInfo(), window.admin.getLanguage()]);
  if (info.ok) port = info.data.port;
  setup();
  useLanguage(lang.ok && lang.data !== "N/A" ? lang.data : "en");
  if (lang.ok && lang.data === "N/A") { document.body.removeAttribute("data-pending"); await pickLanguage(); }
  // 잠겨 있으면 내용을 그리기 전에 잠금 화면이 먼저 덮는다
  await startLock(() => void refresh());
  render();
  document.body.removeAttribute("data-pending");
  await poll();
}

void boot();
