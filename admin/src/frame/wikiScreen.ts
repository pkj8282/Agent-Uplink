// 새 UI의 Wiki 화면(보기만). 브라우저 뷰어의 Wiki(hub/wiki/page.ts)를 함수 구성 그대로 옮긴 것:
// 지식집 목록 → 약속 → 숫자 → 표 → 칸의 요소 → 글. 다른 점은 요청(IPC)·주소 대신 방문 기록·창 대신 칸의 스크롤.
// 사용자·AI가 쓴 글은 전부 textContent로만 넣는다(HTML로 해석되지 않음).
import { localeOf } from "../i18n.js";
import { getLang, tr } from "../renderer/lang.js";
import type { AdminKey } from "../messages.js";
import type {
  WikiAxis, WikiCount, WikiItemView, WikiLink, WikiPart, WikiParts, WikiPlace, WikiRead, WikiSearch, WikiSpaces, WikiSpaceView,
} from "../types.js";
import { el } from "./dom.js";
import type { Screen, ScreenContext } from "./screens.js";
import { backRoute, goRoute, startHistory, type WikiRoute } from "./wiki.js";

type Group = NonNullable<WikiSpaceView["groups"]>[number];
type Where = Record<number, number[]>;
/** 아공간마다 고른 축과 칸. 다시 돌아와도 남는다. */
interface Look { n: number; row: number; col: number; by: number; where: Record<number, number>; cell: string | null }

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => el(tag, cls, text);
function act(cls: string, text: string | undefined, fn: (e: Event) => void): HTMLButtonElement {
  const b = h("button", cls, text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
const t = (k: string, params?: object) => tr(`fr_wiki_${k}` as AdminKey, params);

const axisName = (a: WikiAxis, i: number) => a.name || t("axis", { n: i });
const valueName = (a: WikiAxis, v: number) => a.values[v]?.name || String(v);
const placeText = (p: WikiPlace[]) => p.map((x) => x.label || `${x.name || t("axis", { n: x.axis })} ${x.value}`).join(" × ");
const places = (p: WikiPlace[]) => {
  const d = h("div", "places");
  for (const x of p) d.append(h("span", "", (x.name ? `${x.name}: ` : "") + (x.label || (x.name ? "" : `${t("axis", { n: x.axis })}: `) + x.value)));
  return d;
};
const confirmedMark = (c: unknown) => h("span", c ? "ok" : "no", t(c ? "confirmed" : "not_confirmed"));
const countText = (c: WikiCount) => `${t("counts", { n: c.items, m: c.contents })} · ${t("confirmed_n", { n: c.confirmed })}${c.links ? ` · ${t("links_n", { n: c.links })}` : ""}`;
const broken = (n: number) => (n ? [h("p", "note", t("broken", { n }))] : []);

export function createWikiScreen(ctx: ScreenContext): Screen {
  const root = h("div", "screen wiki");
  const off = h("div", "notice");
  const offTitle = h("p", "strong");
  const offText = h("p");
  off.append(offTitle, offText);
  const page = h("div", "wiki-body");
  root.append(off, page);
  const looks = new Map<string, Look>();
  let visits = startHistory();
  let ticket = 0; // 늦게 온 답이 새 화면을 덮지 않게
  let drawn = ""; // 마지막으로 그린 언어. 빈 값 = 다시 불러온다
  let scroll = 0; // 칸의 화면을 바꿔 가려져도 보던 위치를 지킨다

  root.addEventListener("scroll", () => { scroll = root.scrollTop; }, { passive: true });
  root.addEventListener("keydown", (e) => { if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); back(); } });

  async function ask<T>(read: WikiRead, args: object): Promise<T> {
    const r = await window.admin.wiki(read, args as Record<string, unknown>);
    if (!r.ok) throw new Error(r.error);
    return r.data as T;
  }
  const go = (route: WikiRoute) => { visits = goRoute(visits, route, root.scrollTop); void show(); };
  function back(): void {
    if (visits.past.length === 0) return;
    visits = backRoute(visits);
    void show();
  }

  const notes = new WeakMap<HTMLElement, HTMLElement>();
  /** 화면 안에서 누른 것이 읽다가 실패하면 그 바로 뒤에 알린다. */
  async function attempt(at: HTMLElement, fn: () => Promise<void>): Promise<void> {
    notes.get(at)?.remove();
    try {
      await fn();
    } catch (e) {
      const note = h("p", "note", `${t("failed")}: ${(e as Error).message}`);
      notes.set(at, note);
      at.after(note);
    }
  }
  /** 더 읽어 오는 버튼: 답이 올 때까지 다시 눌리지 않고, 실패하면 남는다. */
  function reader(cls: string, text: string, fn: (b: HTMLButtonElement) => Promise<void>): HTMLButtonElement {
    const b = act(cls, text, async () => {
      b.disabled = true;
      await attempt(b, () => fn(b));
      b.disabled = false;
    });
    return b;
  }

  function frame(crumbs: { text: string; route?: WikiRoute }[], query = ""): HTMLElement {
    const bar = h("div", "bar"), nav = h("nav", "crumbs"), tools = h("div", "tools"), form = h("form"), input = h("input");
    const prev = act("btn", t("back"), back);
    prev.disabled = visits.past.length === 0;
    nav.append(prev, act("link", t("home"), () => go({ page: "home" })));
    for (const c of crumbs) {
      const route = c.route;
      nav.append(document.createTextNode(" › "), route ? act("link", c.text, () => go(route)) : h("span", "", c.text));
    }
    input.type = "search";
    input.placeholder = t("search");
    input.setAttribute("aria-label", t("search"));
    input.value = query;
    input.maxLength = 1000; // Hub가 받는 찾는 말의 길이
    const find = h("button", "btn", t("search_button"));
    find.type = "submit";
    form.append(input, find);
    form.addEventListener("submit", (e) => { e.preventDefault(); if (input.value.trim()) go({ page: "search", query: input.value.trim() }); });
    const failed = h("p", "note");
    failed.hidden = true;
    // 주소창의 새로 고침 대신. 브라우저로 여는 길도 그대로 둔다
    tools.append(form, act("btn", t("reload"), () => void show()), act("btn", tr("btn_open_wiki"), async () => {
      const r = await window.admin.openViewer("wiki");
      failed.hidden = r.ok;
      failed.textContent = r.ok ? "" : tr("viewer_open_failed", { detail: r.error });
    }));
    bar.append(nav, tools);
    const main = h("div");
    page.replaceChildren(bar, failed, main);
    return main;
  }

  async function home(my: number): Promise<void> {
    const r = await ask<WikiSpaces>("explore", {});
    if (my !== ticket) return;
    const main = frame([]);
    main.append(h("h2", "", t("home")));
    if (!r.spaces.length) main.append(h("p", "dim", t("none")));
    for (const s of r.spaces) {
      const b = act("open", undefined, () => go({ page: "space", uuid: s.uuid }));
      b.append(h("b", "", s.title));
      if (s.summary) b.append(h("span", "", s.summary));
      b.append(h("span", "", s.axes.map(axisName).join(" × ") + (s.axes.length ? " · " : "") + countText(s)));
      main.append(b);
    }
    main.append(...broken(r.problems));
  }

  // 모든 묶음을 가져온다(한 번에 100개).
  async function groups(uuid: string, axes: number[], where: Where): Promise<Group[]> {
    const out: Group[] = [];
    for (;;) {
      const r = await ask<WikiSpaceView>("explore", { uuid, group: axes, where, offset: out.length });
      const got = r.groups ?? [];
      out.push(...got);
      if (!got.length || out.length >= r.total || out.length >= 20000) return out;
    }
  }

  async function space(my: number, uuid: string): Promise<void> {
    const s = await ask<WikiSpaceView>("explore", { uuid });
    if (my !== ticket) return;
    const n = s.axes.length;
    let v = looks.get(uuid);
    if (!v || v.n !== n) {
      const row = s.view ? s.view[0] : 0;
      const col = s.view ? (s.view.length > 1 ? s.view[1] : -1) : n > 1 ? 1 : -1;
      v = { n, row, col, by: row, where: {}, cell: null };
      looks.set(uuid, v);
    }
    const look = v;
    const main = frame([{ text: s.title }]);
    main.append(h("h2", "", s.title));
    if (s.summary) main.append(h("p", "dim", s.summary));
    const pr = h("section", "promise");
    pr.append(h("b", "", t("promise")));
    for (const c of s.promise) {
      if (c.body !== undefined) {
        if (s.promise.length > 1) pr.append(h("div", "dim", c.title));
        pr.append(h("div", "text", c.body));
      } else {
        pr.append(reader("link", c.title, async (at) => {
          const r = await ask<WikiParts>("read", { ids: [c.uuid] });
          if (!r.parts.length) throw new Error(t("gone")); // 그 사이 지워진 글은 parts가 비어 온다
          at.replaceWith(h("div", "dim", c.title), h("div", "text", r.parts[0].body));
        }));
      }
    }
    main.append(pr);
    const numbers = h("section"), table = h("section"), cell = h("section");
    main.append(numbers, table, cell, ...broken(s.problems));

    const values = (axis: number, used: Iterable<number>) => [...new Set([...s.axes[axis].values.keys(), ...used])].sort((a, b) => a - b);
    const copy = (l: Look): Look => ({ ...l, where: { ...l.where } });
    let onScreen = copy(look); // 지금 화면이 보여 주는 고른 값
    let drawNo = 0; // 늦게 온 답이 뒤에 고른 것을 덮지 않게
    let resets: (() => void)[] = []; // 선택 상자를 화면에 맞는 값으로
    /** 고른 값을 바꿔 다시 그린다. 실패하면 화면에 보이던 값으로 되돌린다. */
    function choose(at: HTMLElement, set: () => void): void {
      set();
      const mine = drawNo + 1;
      void attempt(at, async () => {
        try {
          await draw();
        } catch (e) {
          if (my !== ticket || mine !== drawNo) return; // 이 화면을 떠났거나 그 뒤에 다시 고른 것이 있다
          Object.assign(look, copy(onScreen));
          for (const reset of resets) reset();
          throw e;
        }
      });
    }
    const picker = (label: string, now: number, options: [number, string][], set: (x: number) => void) => {
      const l = h("label", "", `${label} `), e = h("select");
      for (const o of options) e.append(new Option(o[1], String(o[0])));
      e.value = String(now);
      resets.push(() => { e.value = String(now); });
      e.addEventListener("change", () => choose(l.parentElement!, () => { set(Number(e.value)); look.cell = null; }));
      l.append(e);
      return l;
    };
    const axesList: [number, string][] = s.axes.map((a, i) => [i, axisName(a, i)]);
    const numbered = new Map<number, [number, string][]>(); // 이름 없는 축: 쓰이는 번호를 고르게 한다
    for (let i = 0; i < Math.min(n, 12); i++) {
      if (!s.axes[i].values.length) numbered.set(i, (await groups(uuid, [i], {})).map((g) => [g.place[0].value, String(g.place[0].value)]));
    }
    if (my !== ticket) return;

    // 다 읽은 뒤에 그린다 — 도중에 실패하면 화면은 그대로다
    async function draw(): Promise<void> {
      const mine = ++drawNo;
      const where: Where = {};
      for (const [k, x] of Object.entries(look.where)) where[Number(k)] = [x];
      const gridWhere = { ...where };
      delete gridWhere[look.row];
      delete gridWhere[look.col];
      const others = { ...where };
      delete others[look.by];
      let inCellWhere: Where | null = n ? null : gridWhere;
      if (n && look.cell !== null) {
        const k = look.cell.split(",").map(Number);
        inCellWhere = { ...gridWhere, [look.row]: [k[0]] };
        if (look.col >= 0) inCellWhere[look.col] = [k[1]];
      }
      const [nums, cells, inCell] = await Promise.all([
        n ? groups(uuid, [look.by], others) : Promise.resolve([] as Group[]),
        n ? groups(uuid, look.col < 0 ? [look.row] : [look.row, look.col], gridWhere) : Promise.resolve([] as Group[]),
        inCellWhere ? ask<WikiSpaceView>("explore", { uuid, where: inCellWhere }) : Promise.resolve(null),
      ]);
      if (my !== ticket || mine !== drawNo) return;
      resets = [];
      if (n) {
        numbers.replaceChildren(h("h3", "", t("numbers")));
        const pick = h("div", "picks");
        pick.append(picker(t("numbers_by"), look.by, axesList, (x) => { look.by = x; }));
        numbers.append(pick);
        const most = Math.max(1, ...nums.map((g) => g.contents)), byValue = new Map(nums.map((g) => [g.place[0].value, g]));
        for (const x of values(look.by, byValue.keys())) {
          const g = byValue.get(x) ?? { items: 0, contents: 0, confirmed: 0, links: 0 }, a = s.axes[look.by];
          const on = look.where[look.by] === x;
          const b: HTMLButtonElement = act("num", undefined, () => choose(b, () => { if (on) delete look.where[look.by]; else look.where[look.by] = x; look.cell = null; }));
          b.setAttribute("aria-pressed", String(on));
          const name = h("span", "", valueName(a, x));
          const note = a.values[x]?.note;
          if (note) name.append(h("small", "", note));
          const track = h("span", "track"), ok = h("i", "ok"), rest = h("i");
          ok.style.width = `${(g.confirmed / most) * 100}%`;
          rest.style.width = `${((g.contents - g.confirmed) / most) * 100}%`;
          track.append(ok, rest);
          b.append(name, track, h("span", "dim", countText(g)));
          numbers.append(b);
        }
      }
      table.replaceChildren();
      if (n) {
        table.append(h("h3", "", t("table")));
        const pick = h("div", "picks");
        pick.append(
          picker(t("row"), look.row, axesList, (x) => { if (x === look.col) look.col = look.row; look.row = x; }),
          picker(t("col"), look.col, [[-1, t("no_col")], ...axesList], (x) => { if (x === look.row) look.row = look.col < 0 ? (x ? 0 : 1) % n : look.col; look.col = x === look.row ? -1 : x; }),
        );
        s.axes.forEach((a, i) => {
          if (i === look.row || i === look.col) return;
          const options = numbered.get(i) ?? a.values.map((_, x): [number, string] => [x, valueName(a, x)]);
          pick.append(picker(axisName(a, i), look.where[i] ?? -1, [[-1, t("all")], ...options], (x) => { if (x < 0) delete look.where[i]; else look.where[i] = x; }));
        });
        table.append(pick, h("p", "dim", t("pick_cell")));
        const sc = h("div", "scroll");
        const at = new Map(cells.map((g) => [g.place.map((p) => p.value).join(), g]));
        const keep = (axis: number, list: number[]) => (look.where[axis] === undefined ? list : list.filter((x) => x === look.where[axis]));
        const rows = keep(look.row, values(look.row, cells.map((g) => g.place[0].value)));
        const cols: (number | null)[] = look.col < 0 ? [null] : keep(look.col, values(look.col, cells.map((g) => g.place[1].value)));
        const grid = h("table"), head = h("thead"), line0 = h("tr"), body = h("tbody");
        line0.append(h("th", "", look.col < 0 ? axisName(s.axes[look.row], look.row) : `${axisName(s.axes[look.row], look.row)} / ${axisName(s.axes[look.col], look.col)}`));
        for (const c of cols) line0.append(h("th", "", c === null ? "" : valueName(s.axes[look.col], c)));
        head.append(line0);
        for (const r of rows) {
          const line = h("tr");
          line.append(h("th", "", valueName(s.axes[look.row], r)));
          for (const c of cols) {
            const td = h("td"), key = c === null ? String(r) : `${r},${c}`, g = at.get(key);
            if (!g) td.append(h("span", "hole", t("empty")));
            else {
              const b = act(g.items ? "" : "only", undefined, () => choose(sc, () => { look.cell = key; }));
              b.append(
                h("div", "", g.items ? t("counts", { n: g.items, m: g.contents }) : t("links_n", { n: g.links ?? 0 })),
                h("small", "", t("confirmed_n", { n: g.confirmed }) + (g.items && g.links ? ` · ${t("links_n", { n: g.links })}` : "")),
              );
              b.setAttribute("aria-pressed", String(look.cell === key));
              td.append(b);
            }
            line.append(td);
          }
          body.append(line);
        }
        grid.append(head, body);
        sc.append(grid);
        table.append(sc);
      }
      cell.replaceChildren();
      if (inCell) fill(inCellWhere!, inCell);
      onScreen = copy(look);
    }

    function fill(w: Where, r: WikiSpaceView): void {
      cell.append(h("h3", "", t(n ? "in_cell" : "items")));
      let shown = 0;
      const more = (list: WikiSpaceView["items"]) => {
        for (const i of list) {
          const b = act("open", undefined, () => go({ page: "item", uuid: i.uuid }));
          b.append(h("b", "", i.title));
          if (i.summary) b.append(h("span", "", i.summary));
          b.append(h("span", "", `${placeText(i.place)} · ${t("confirmed_n", { n: `${i.confirmed}/${i.contents}` })}`));
          cell.insertBefore(b, end);
        }
        shown += list.length;
        end.hidden = shown >= r.total;
        end.textContent = t("more", { n: r.total - shown });
      };
      const end = reader("btn", "", async () => { more((await ask<WikiSpaceView>("explore", { uuid, where: w, offset: shown })).items); });
      cell.append(end);
      more(r.items);
      links(cell, r.links, r.linksMore);
      if (n) reveal(cell);
    }
    await draw();
  }

  /** 고른 칸의 목록이 보이게. scrollIntoView는 바깥 틀까지 밀 수 있어 이 화면의 스크롤만 옮긴다. */
  function reveal(e: HTMLElement): void {
    const box = root.getBoundingClientRect(), r = e.getBoundingClientRect();
    if (r.bottom > box.bottom) root.scrollTop += Math.min(r.bottom - box.bottom, r.top - box.top);
    else if (r.top < box.top) root.scrollTop += r.top - box.top;
  }

  function links(to: HTMLElement, list: WikiLink[], more: number): void {
    if (!list.length) return;
    to.append(h("h3", "", t("links")));
    for (const l of list) {
      const b = act("open", undefined, () => go({ page: "item", uuid: l.in.uuid }));
      b.append(h("b", "", `→ ${l.title}`), h("span", "", t("link_home", { n: l.in.title + (l.in.place.length ? ` [${placeText(l.in.place)}]` : "") })));
      to.append(b);
    }
    if (more) to.append(h("p", "dim", t("more", { n: more })));
  }

  const when = (ms: number) => new Date(ms).toLocaleString(localeOf(getLang()));
  function entry(p: WikiPart): HTMLElement {
    const a = h("article");
    a.append(h("h4", "", p.title));
    const line = h("div", "dim", `${t("by", { n: p.byName, m: when(p.at) })} · `);
    line.append(confirmedMark(p.confirmed));
    a.append(line);
    if (p.confirmed) a.append(h("div", "dim", t("how", { n: p.confirmed.how, m: p.confirmed.byName })));
    a.append(h("div", "text", p.body));
    if (p.also) {
      const d = h("div", "dim", `${t("also")}: `);
      d.append(document.createTextNode(p.also.map((x) => `[${placeText(x)}]`).join(" ")));
      a.append(d);
    }
    const b = reader("link", t("history"), async (at) => {
      const old: WikiPart[] = [];
      for (let before: number | undefined = p.rev; before !== undefined;) {
        const r: WikiParts = await ask<WikiParts>("read", { ids: [p.uuid], history: true, before });
        old.push(...r.parts);
        before = r.before;
      }
      const box = h("div");
      if (!old.length) box.append(h("p", "dim", t("history_none")));
      for (const o of old) {
        const d = h("div", "old");
        d.append(h("b", "", t("history_rev", { n: o.rev }) + (o.title !== p.title ? ` · ${o.title}` : "")), h("div", "dim", t("by", { n: o.byName, m: when(o.at) })), h("div", "text", o.body));
        box.append(d);
      }
      at.replaceWith(box);
    });
    if (p.rev > 1) a.append(b);
    return a;
  }

  async function item(my: number, uuid: string): Promise<void> {
    const i = await ask<WikiItemView>("explore", { uuid });
    if (my !== ticket) return;
    const main = frame([{ text: i.space.title, route: { page: "space", uuid: i.space.uuid } }, { text: i.title }]);
    main.append(h("h2", "", i.title));
    if (i.place.length) main.append(places(i.place));
    if (i.summary) main.append(h("p", "dim", i.summary));
    const box = h("div");
    main.append(box);
    const ids = i.contents.map((c) => c.uuid);
    async function load(): Promise<void> {
      const batch = ids.slice(0, 20);
      const r = await ask<WikiParts>("read", { ids: batch });
      if (my !== ticket) return;
      ids.splice(0, batch.length, ...r.rest); // 답을 받은 뒤에야 목록에서 뺀다
      for (const p of r.parts) box.append(entry(p));
      if (ids.length) {
        const b = reader("btn", t("more", { n: ids.length }), async () => { await load(); b.remove(); });
        box.append(b);
      }
    }
    if (ids.length) await load();
    if (my !== ticket) return;
    links(main, i.links, 0);
    const near = i.near.filter((x) => x.items.length || x.empty.length);
    if (near.length) {
      main.append(h("h3", "", t("near")), h("p", "dim", t("near_hint")));
      const g = h("div", "near");
      for (const x of near) {
        const d = h("div");
        for (const o of x.items) d.append(act("link", `${o.label || o.value} → ${o.title}`, () => go({ page: "item", uuid: o.uuid })));
        if (x.more) d.append(h("span", "dim", t("more", { n: x.more })));
        for (const o of x.empty) d.append(h("span", "dim", `${o.label || o.value} (${t("empty")})`));
        if (x.emptyMore) d.append(h("span", "dim", t("more", { n: x.emptyMore })));
        g.append(h("b", "", x.name || t("axis", { n: x.axis })), d);
      }
      main.append(g);
    }
  }

  async function results(my: number, query: string): Promise<void> {
    const r = await ask<WikiSearch>("search", { query });
    if (my !== ticket) return;
    const main = frame([{ text: t("search_button") }], query);
    main.append(h("h2", "", t("results", { n: query, m: r.total })));
    if (!r.hits.length) main.append(h("p", "dim", t("no_results")));
    for (const x of r.hits) {
      const b = act("open", undefined, () => go(x.in.space ? { page: "space", uuid: x.in.uuid } : { page: "item", uuid: x.in.uuid }));
      b.append(h("b", "", `${x.title} `), confirmedMark(x.confirmed), h("span", "", `${x.space} › ${x.in.title}${x.in.place.length ? ` [${placeText(x.in.place)}]` : ""}`), h("span", "", x.snippet));
      main.append(b);
    }
  }

  async function show(): Promise<void> {
    const my = ++ticket, visit = visits.now, route = visit.route;
    try {
      if (!page.childNodes.length) page.replaceChildren(h("p", "dim", t("loading")));
      if (route.page === "space") await space(my, route.uuid);
      else if (route.page === "item") await item(my, route.uuid);
      else if (route.page === "search") await results(my, route.query);
      else await home(my);
      if (my === ticket) root.scrollTop = scroll = visit.scroll;
    } catch (e) {
      if (my !== ticket) return;
      const main = frame([]);
      main.append(h("p", "note", `${t("failed")}: ${(e as Error).message}`), act("btn", t("reload"), () => void show()));
    }
  }

  return { root, update: () => {
    const on = ctx.hub().snapshot?.config.wiki;
    if (on === undefined && !ctx.hub().snapshot) return; // 아직 Hub 상태를 모른다
    off.hidden = on === true;
    page.hidden = on !== true;
    offTitle.textContent = tr("kind_wiki");
    offText.textContent = tr("fr_wiki_off");
    if (on !== true) { drawn = ""; ticket++; return; }
    if (drawn !== getLang()) { drawn = getLang(); void show(); }
    else if (root.scrollTop === 0 && scroll > 0) root.scrollTop = scroll;
  } };
}
