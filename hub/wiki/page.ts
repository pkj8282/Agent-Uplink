// 웹 뷰어의 Wiki 화면(v3.3, 보기 전용). 큰 지식망을 한 번에 쏟지 않고 약속 → 숫자 → 표 → 글 순서로 좁혀 들어간다.
// 사용자·AI가 쓴 글은 전부 textContent로만 넣는다(HTML로 해석되지 않음).
import { WIKI_PAGE_MESSAGES } from "./messages.js";
import { localeOf, type Lang } from "../../shared/i18n.js";

export const WIKI_CSS = `
  #tabs { display: inline-flex; gap: 4px; }
  #tabs button { font: inherit; padding: 4px 14px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
  #tabs button[aria-selected=true] { background: rgba(127,127,127,0.18); font-weight: 600; }
  #tabs button:hover { border-color: rgba(127,127,127,0.5); }
  #wiki { --line: rgba(127,127,127,0.32); --soft: rgba(127,127,127,0.1); --dim: color-mix(in srgb, currentColor 62%, transparent); --go: light-dark(#0a6b5c, #4fd1b8); --warn: light-dark(#8a5a00, #e5b454);
    font-family: system-ui, "Segoe UI", "Malgun Gothic", sans-serif; font-size: 15px; line-height: 1.6; max-width: 1080px; margin: 0 auto; }
  #wiki h2 { font-size: 22px; line-height: 1.35; margin: 18px 0 2px; overflow-wrap: anywhere; }
  #wiki h3 { font-size: 15px; margin: 30px 0 8px; }
  #wiki p { margin: 0 0 8px; }
  #wiki .dim { color: var(--dim); }
  #wiki button, #wiki select, #wiki input { font: inherit; color: inherit; }
  #wiki :focus-visible { outline: 2px solid var(--go); outline-offset: 2px; }
  #wiki .bar { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
  #wiki .crumbs button, #wiki .link { background: none; border: 0; padding: 0; color: var(--go); cursor: pointer; text-align: left; overflow-wrap: anywhere; }
  #wiki .crumbs button:hover, #wiki .link:hover { text-decoration: underline; }
  #wiki form { display: flex; gap: 6px; flex: 1 1 260px; max-width: 420px; }
  #wiki input[type=search] { flex: 1; min-width: 0; padding: 5px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; }
  #wiki .btn { padding: 5px 12px; border: 1px solid var(--line); border-radius: 6px; background: transparent; cursor: pointer; }
  #wiki .btn:hover { background: var(--soft); }
  #wiki .open { display: block; width: 100%; text-align: left; background: none; border: 0; border-top: 1px solid var(--line); padding: 12px 6px; cursor: pointer; }
  #wiki .open:last-child { border-bottom: 1px solid var(--line); }
  #wiki .open:hover { background: var(--soft); }
  #wiki .open b { font-size: 16px; overflow-wrap: anywhere; }
  #wiki .open span { display: block; color: var(--dim); font-size: 14px; overflow-wrap: anywhere; }
  #wiki .text { white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
  #wiki .promise { border-left: 3px solid var(--go); padding: 2px 0 2px 14px; margin-top: 16px; }
  #wiki .promise .text { max-height: 16em; overflow: auto; }
  #wiki .num { display: grid; grid-template-columns: 190px 1fr 290px; gap: 4px 14px; width: 100%; align-items: center; padding: 6px; background: none; border: 0; border-radius: 6px; text-align: left; cursor: pointer; }
  #wiki .num:hover { background: var(--soft); }
  #wiki .num[aria-pressed=true] { background: var(--soft); box-shadow: inset 3px 0 0 var(--go); }
  #wiki .num small { display: block; color: var(--dim); font-size: 13px; line-height: 1.35; overflow-wrap: anywhere; }
  #wiki .track { height: 10px; background: var(--soft); border-radius: 5px; overflow: hidden; display: flex; }
  #wiki .track i { background: color-mix(in srgb, var(--go) 40%, transparent); }
  #wiki .track i.ok { background: var(--go); }
  #wiki .picks { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 10px; }
  #wiki select { padding: 4px 6px; border: 1px solid var(--line); border-radius: 6px; background: Canvas; max-width: 220px; }
  #wiki .scroll { overflow: auto; max-height: 70vh; border: 1px solid var(--line); border-radius: 8px; }
  #wiki table { border-collapse: separate; border-spacing: 0; min-width: 100%; }
  #wiki th { position: sticky; background: Canvas; font-size: 14px; font-weight: 600; padding: 7px 10px; text-align: left; z-index: 1; max-width: 200px; }
  #wiki thead th { top: 0; border-bottom: 1px solid var(--line); }
  #wiki tbody th { left: 0; border-right: 1px solid var(--line); }
  #wiki thead th:first-child { left: 0; z-index: 2; }
  #wiki td { padding: 3px; min-width: 96px; height: 52px; }
  #wiki td button { width: 100%; min-height: 46px; border: 1px solid var(--line); border-radius: 6px; background: transparent; cursor: pointer; text-align: left; padding: 4px 9px; line-height: 1.3; }
  #wiki td button:hover { background: var(--soft); }
  #wiki td button[aria-pressed=true] { border-color: var(--go); box-shadow: inset 0 0 0 1px var(--go); }
  #wiki td button.only { border-style: dashed; }
  #wiki td small, #wiki .hole { color: var(--dim); font-size: 13px; }
  #wiki .hole { padding: 0 10px; }
  #wiki .places { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
  #wiki .places span { font-size: 13px; border: 1px solid var(--line); border-radius: 5px; padding: 1px 8px; overflow-wrap: anywhere; }
  #wiki article { border-top: 1px solid var(--line); padding: 16px 0 10px; }
  #wiki article h4 { font-size: 18px; line-height: 1.4; margin: 0 0 2px; overflow-wrap: anywhere; }
  #wiki article .text { margin: 10px 0; }
  #wiki .ok, #wiki .no { font-size: 14px; font-weight: 600; }
  #wiki .ok { color: var(--go); } #wiki .no { color: var(--warn); }
  #wiki .old { border-left: 2px solid var(--line); padding-left: 12px; margin: 10px 0; }
  #wiki .near { display: grid; grid-template-columns: minmax(70px, auto) 1fr; gap: 6px 14px; }
  #wiki .near div { display: flex; flex-wrap: wrap; gap: 4px 14px; }
  #wiki .note { color: var(--warn); margin-top: 20px; }
  #wiki thead th:first-child { width: 110px; }
  @media (max-width: 760px) { #wiki .num { grid-template-columns: 1fr; } }
`;

export const wikiTabs = (lang: Lang): string => {
  const t = WIKI_PAGE_MESSAGES[lang];
  return `<div id="tabs" role="tablist"><button type="button" role="tab" id="tab-log" aria-selected="true" aria-controls="logview">${t.tab_log}</button><button type="button" role="tab" id="tab-wiki" aria-selected="false" aria-controls="wiki">${t.tab_wiki}</button></div>`;
};

/** 페이지 스크립트. viewer.ts의 q()(세션 값)와 showAuth()를 쓴다. 이 안에서는 백틱과 달러-중괄호를 쓰지 않는다. */
export const wikiScript = (lang: Lang): string => `
  const WT = ${JSON.stringify(WIKI_PAGE_MESSAGES[lang]).replaceAll("<", "\\u003c")};
  const WLOCALE = ${JSON.stringify(localeOf(lang))};
` + String.raw`
  const wiki = document.getElementById("wiki");
  const logview = document.getElementById("logview");
  const tt = (k, n, m) => WT[k].replace("{n}", () => String(n)).replace("{m}", () => String(m));
  let ticket = 0; // a late answer must not cover a newer screen

  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function act(cls, text, fn) { const b = h("button", cls, text); b.type = "button"; b.addEventListener("click", fn); return b; }
  async function ask(op, args) {
    // The browser's own network and parse errors are not shown.
    const noReply = () => { throw new Error(WT.no_reply); };
    const r = await fetch("/wiki" + q() + "&op=" + op + "&q=" + encodeURIComponent(JSON.stringify(args))).catch(noReply);
    if (r.status === 401) { showAuth(); throw new Error("auth"); }
    const j = await r.json().catch(noReply);
    if (!r.ok) throw new Error(j.error || String(r.status));
    return j;
  }
  const go = (hash) => { if (location.hash === "#" + hash) route(); else location.hash = hash; };
  const axisName = (a, i) => a.name || tt("axis", i);
  const valueName = (a, v) => (a.values[v] && a.values[v].name) || String(v);
  const placeText = (p) => p.map((x) => x.label || (x.name || tt("axis", x.axis)) + " " + x.value).join(" × ");
  const places = (p) => { const d = h("div", "places"); for (const x of p) d.append(h("span", "", (x.name ? x.name + ": " : "") + (x.label || (x.name ? "" : tt("axis", x.axis) + ": ") + x.value))); return d; };
  const state = (c) => h("span", c ? "ok" : "no", c ? WT.confirmed : WT.not_confirmed);
  const countText = (c) => tt("counts", c.items, c.contents) + " · " + tt("confirmed_n", c.confirmed) + (c.links ? " · " + tt("links_n", c.links) : "");

  const notes = new WeakMap();
  // A button that reads from the hub tells right after itself when the read fails.
  async function attempt(at, fn) {
    if (notes.has(at)) notes.get(at).remove();
    try { await fn(); }
    catch (e) {
      const note = h("p", "note", e.message === "auth" ? authNote.textContent : WT.failed + ": " + e.message);
      notes.set(at, note); at.after(note);
    }
  }
  // A "read more" button: not pressed twice while waiting, and it stays when the read fails.
  function reader(cls, text, fn) {
    const b = act(cls, text, async () => { b.disabled = true; await attempt(b, () => fn(b)); b.disabled = false; });
    return b;
  }

  function frame(crumbs, query) {
    const bar = h("div", "bar"), nav = h("nav", "crumbs"), form = h("form"), input = h("input");
    nav.append(act("", WT.home, () => go("w")));
    for (const c of crumbs) { nav.append(document.createTextNode(" › "), c.hash ? act("", c.text, () => go(c.hash)) : h("span", "", c.text)); }
    input.type = "search"; input.placeholder = WT.search; input.setAttribute("aria-label", WT.search); input.value = query || ""; input.maxLength = 1000;
    const find = h("button", "btn", WT.search_button); find.type = "submit";
    form.append(input, find);
    form.addEventListener("submit", (e) => { e.preventDefault(); if (input.value.trim()) go("w/q/" + encodeURIComponent(input.value.trim())); });
    bar.append(nav, form);
    const main = h("div"); wiki.replaceChildren(bar, main);
    return main;
  }
  const broken = (n) => (n ? [h("p", "note", tt("broken", n))] : []);

  async function home(my) {
    const r = await ask("explore", {}); if (my !== ticket) return;
    const main = frame([]);
    main.append(h("h2", "", WT.home));
    if (!r.spaces.length) main.append(h("p", "dim", WT.none));
    for (const s of r.spaces) {
      const b = act("open", undefined, () => go("w/s/" + s.uuid));
      b.append(h("b", "", s.title));
      if (s.summary) b.append(h("span", "", s.summary));
      b.append(h("span", "", s.axes.map(axisName).join(" × ") + (s.axes.length ? " · " : "") + countText(s)));
      main.append(b);
    }
    main.append(...broken(r.problems));
  }

  // Fetch every group (100 at a time).
  async function groups(uuid, axes, where) {
    const out = [];
    for (;;) {
      const r = await ask("explore", { uuid: uuid, group: axes, where: where, offset: out.length });
      out.push(...r.groups);
      if (!r.groups.length || out.length >= r.total || out.length >= 20000) return out;
    }
  }

  const looks = new Map(); // axes and picks per subspace, kept when coming back
  async function space(my, uuid) {
    const s = await ask("explore", { uuid: uuid }); if (my !== ticket) return;
    const n = s.axes.length;
    let v = looks.get(uuid);
    if (!v || v.n !== n) {
      const row = s.view ? s.view[0] : 0;
      const col = s.view ? (s.view.length > 1 ? s.view[1] : -1) : n > 1 ? 1 : -1;
      v = { n: n, row: row, col: col, by: row, where: {}, cell: null }; looks.set(uuid, v);
    }
    const main = frame([{ text: s.title }]);
    main.append(h("h2", "", s.title));
    if (s.summary) main.append(h("p", "dim", s.summary));
    const pr = h("section", "promise"); pr.append(h("b", "", WT.promise));
    for (const c of s.promise) {
      if (c.body !== undefined) { if (s.promise.length > 1) pr.append(h("div", "dim", c.title)); pr.append(h("div", "text", c.body)); }
      else pr.append(reader("link", c.title, async (at) => { const r = await ask("read", { ids: [c.uuid] }); if (!r.parts.length) throw new Error(WT.gone); at.replaceWith(h("div", "dim", c.title), h("div", "text", r.parts[0].body)); }));
    }
    main.append(pr);
    const numbers = h("section"), table = h("section"), cell = h("section");
    main.append(numbers, table, cell, ...broken(s.problems));

    const values = (axis, used) => [...new Set([...s.axes[axis].values.keys(), ...used])].sort((a, b) => a - b);
    const copy = (l) => ({ ...l, where: { ...l.where } });
    let onScreen = copy(v); // the picks the screen shows now
    let drawNo = 0; // a late answer must not cover a later pick
    let resets = []; // put the select boxes back to what the screen shows
    // Change a pick and draw again. When that fails, go back to the picks on screen.
    function choose(at, set) {
      set();
      const mine = drawNo + 1;
      void attempt(at, async () => {
        try { await draw(); }
        catch (e) {
          if (my !== ticket || mine !== drawNo) return; // left this screen or picked again
          Object.assign(v, copy(onScreen));
          for (const reset of resets) reset();
          throw e;
        }
      });
    }
    const picker = (label, now, options, set) => {
      const l = h("label", "", label + " "), e = h("select");
      for (const o of options) { const x = h("option", "", o[1]); x.value = String(o[0]); e.append(x); }
      e.value = String(now); resets.push(() => { e.value = String(now); });
      e.addEventListener("change", () => choose(l.parentElement, () => { set(Number(e.value)); v.cell = null; }));
      l.append(e); return l;
    };
    const axesList = s.axes.map((a, i) => [i, axisName(a, i)]);
    const numbered = new Map(); // axes without names: offer the numbers in use
    for (let i = 0; i < Math.min(n, 12); i++) if (!s.axes[i].values.length) numbered.set(i, (await groups(uuid, [i], {})).map((g) => [g.place[0].value, String(g.place[0].value)]));
    if (my !== ticket) return;

    // Draw only after everything is read, so a failure leaves the screen as it is.
    async function draw() {
      const mine = ++drawNo;
      const where = {}; for (const k of Object.keys(v.where)) where[k] = [v.where[k]];
      const gridWhere = { ...where }; delete gridWhere[v.row]; delete gridWhere[v.col];
      const others = { ...where }; delete others[v.by];
      let inCellWhere = n ? null : gridWhere;
      if (n && v.cell !== null) {
        const k = v.cell.split(",").map(Number);
        inCellWhere = { ...gridWhere, [v.row]: [k[0]] };
        if (v.col >= 0) inCellWhere[v.col] = [k[1]];
      }
      const [nums, cells, inCell] = await Promise.all([n ? groups(uuid, [v.by], others) : [], n ? groups(uuid, v.col < 0 ? [v.row] : [v.row, v.col], gridWhere) : [], inCellWhere ? ask("explore", { uuid: uuid, where: inCellWhere }) : null]);
      if (my !== ticket || mine !== drawNo) return;
      resets = [];
      if (n) {
        numbers.replaceChildren(h("h3", "", WT.numbers));
        const pick = h("div", "picks"); pick.append(picker(WT.numbers_by, v.by, axesList, (x) => { v.by = x; })); numbers.append(pick);
        const most = Math.max(1, ...nums.map((g) => g.contents)), byValue = new Map(nums.map((g) => [g.place[0].value, g]));
        for (const x of values(v.by, byValue.keys())) {
          const g = byValue.get(x) || { items: 0, contents: 0, confirmed: 0, links: 0 }, a = s.axes[v.by];
          const on = v.where[v.by] === x;
          const b = act("num", undefined, () => choose(b, () => { if (on) delete v.where[v.by]; else v.where[v.by] = x; v.cell = null; }));
          b.setAttribute("aria-pressed", String(on));
          const name = h("span", "", valueName(a, x)); if (a.values[x] && a.values[x].note) name.append(h("small", "", a.values[x].note));
          const track = h("span", "track"), ok = h("i", "ok"), rest = h("i");
          ok.style.width = (g.confirmed / most) * 100 + "%"; rest.style.width = ((g.contents - g.confirmed) / most) * 100 + "%"; track.append(ok, rest);
          b.append(name, track, h("span", "dim", countText(g))); numbers.append(b);
        }
      }
      table.replaceChildren();
      if (n) {
        table.append(h("h3", "", WT.table));
        const pick = h("div", "picks");
        pick.append(picker(WT.row, v.row, axesList, (x) => { if (x === v.col) v.col = v.row; v.row = x; }), picker(WT.col, v.col, [[-1, WT.no_col], ...axesList], (x) => { if (x === v.row) v.row = v.col < 0 ? (x ? 0 : 1) % n : v.col; v.col = x === v.row ? -1 : x; }));
        s.axes.forEach((a, i) => {
          if (i === v.row || i === v.col) return;
          pick.append(picker(axisName(a, i), v.where[i] === undefined ? -1 : v.where[i], [[-1, WT.all], ...(numbered.get(i) || a.values.map((_, x) => [x, valueName(a, x)]))], (x) => { if (x < 0) delete v.where[i]; else v.where[i] = x; }));
        });
        table.append(pick, h("p", "dim", WT.pick_cell));
        const sc = h("div", "scroll");
        const at = new Map(cells.map((g) => [g.place.map((p) => p.value).join(), g]));
        const keep = (axis, list) => (v.where[axis] === undefined ? list : list.filter((x) => x === v.where[axis]));
        const rows = keep(v.row, values(v.row, cells.map((g) => g.place[0].value)));
        const cols = v.col < 0 ? [null] : keep(v.col, values(v.col, cells.map((g) => g.place[1].value)));
        const t = h("table"), head = h("thead"), tr = h("tr"), body = h("tbody");
        tr.append(h("th", "", v.col < 0 ? axisName(s.axes[v.row], v.row) : axisName(s.axes[v.row], v.row) + " / " + axisName(s.axes[v.col], v.col)));
        for (const c of cols) tr.append(h("th", "", c === null ? "" : valueName(s.axes[v.col], c)));
        head.append(tr);
        for (const r of rows) {
          const line = h("tr"); line.append(h("th", "", valueName(s.axes[v.row], r)));
          for (const c of cols) {
            const td = h("td"), key = c === null ? String(r) : r + "," + c, g = at.get(key);
            if (!g) td.append(h("span", "hole", WT.empty));
            else {
              const b = act(g.items ? "" : "only", undefined, () => choose(sc, () => { v.cell = key; }));
              b.append(h("div", "", g.items ? tt("counts", g.items, g.contents) : tt("links_n", g.links)), h("small", "", tt("confirmed_n", g.confirmed) + (g.items && g.links ? " · " + tt("links_n", g.links) : "")));
              b.setAttribute("aria-pressed", String(v.cell === key)); td.append(b);
            }
            line.append(td);
          }
          body.append(line);
        }
        t.append(head, body); sc.append(t); table.append(sc);
      }
      cell.replaceChildren();
      if (inCell) fill(inCellWhere, inCell);
      onScreen = copy(v);
    }

    function fill(w, r) {
      cell.append(h("h3", "", n ? WT.in_cell : WT.items));
      let shown = 0;
      const more = (list) => { for (const i of list) { const b = act("open", undefined, () => go("w/i/" + i.uuid)); b.append(h("b", "", i.title)); if (i.summary) b.append(h("span", "", i.summary)); b.append(h("span", "", placeText(i.place) + " · " + tt("confirmed_n", i.confirmed + "/" + i.contents))); cell.insertBefore(b, end); } shown += list.length; end.hidden = shown >= r.total; end.textContent = tt("more", r.total - shown); };
      const end = reader("btn", "", async () => { more((await ask("explore", { uuid: uuid, where: w, offset: shown })).items); });
      cell.append(end); more(r.items);
      links(cell, r.links, r.linksMore);
      if (n) cell.scrollIntoView({ block: "nearest" });
    }
    await draw();
  }

  function links(to, list, more) {
    if (!list.length) return;
    to.append(h("h3", "", WT.links));
    for (const l of list) { const b = act("open", undefined, () => go("w/i/" + l.in.uuid)); b.append(h("b", "", "→ " + l.title), h("span", "", tt("link_home", l.in.title + (l.in.place.length ? " [" + placeText(l.in.place) + "]" : "")))); to.append(b); }
    if (more) to.append(h("p", "dim", tt("more", more)));
  }

  const when = (t) => new Date(t).toLocaleString(WLOCALE);
  function entry(p) {
    const a = h("article");
    a.append(h("h4", "", p.title));
    const line = h("div", "dim", tt("by", p.byName, when(p.at)) + " · "); line.append(state(p.confirmed)); a.append(line);
    if (p.confirmed) a.append(h("div", "dim", tt("how", p.confirmed.how, p.confirmed.byName)));
    a.append(h("div", "text", p.body));
    if (p.also) { const d = h("div", "dim", WT.also + ": "); d.append(document.createTextNode(p.also.map((x) => "[" + placeText(x) + "]").join(" "))); a.append(d); }
    const b = reader("link", WT.history, async (at) => {
      const old = [];
      for (let before = p.rev; before !== undefined;) { const r = await ask("read", { ids: [p.uuid], history: true, before: before }); old.push(...r.parts); before = r.before; }
      const box = h("div"); if (!old.length) box.append(h("p", "dim", WT.history_none));
      for (const o of old) { const d = h("div", "old"); d.append(h("b", "", tt("history_rev", o.rev) + (o.title !== p.title ? " · " + o.title : "")), h("div", "dim", tt("by", o.byName, when(o.at))), h("div", "text", o.body)); box.append(d); }
      at.replaceWith(box);
    });
    if (p.rev > 1) a.append(b);
    return a;
  }

  async function item(my, uuid) {
    const i = await ask("explore", { uuid: uuid }); if (my !== ticket) return;
    const main = frame([{ text: i.space ? i.space.title : "", hash: i.space ? "w/s/" + i.space.uuid : "" }, { text: i.title }]);
    main.append(h("h2", "", i.title)); if (i.place.length) main.append(places(i.place));
    if (i.summary) main.append(h("p", "dim", i.summary));
    const box = h("div"); main.append(box);
    const ids = i.contents.map((c) => c.uuid);
    async function load() {
      const batch = ids.slice(0, 20);
      const r = await ask("read", { ids: batch }); if (my !== ticket) return;
      ids.splice(0, batch.length, ...r.rest); for (const p of r.parts) box.append(entry(p)); // drop ids only after the answer
      if (ids.length) { const b = reader("btn", tt("more", ids.length), async () => { await load(); b.remove(); }); box.append(b); }
    }
    if (ids.length) await load();
    if (my !== ticket) return;
    links(main, i.links, 0);
    const near = i.near.filter((x) => x.items.length || x.empty.length);
    if (near.length) {
      main.append(h("h3", "", WT.near), h("p", "dim", WT.near_hint)); const g = h("div", "near");
      for (const x of near) {
        const d = h("div");
        for (const o of x.items) d.append(act("link", (o.label || o.value) + " → " + o.title, () => go("w/i/" + o.uuid)));
        if (x.more) d.append(h("span", "dim", tt("more", x.more)));
        for (const o of x.empty) d.append(h("span", "dim", (o.label || o.value) + " (" + WT.empty + ")"));
        if (x.emptyMore) d.append(h("span", "dim", tt("more", x.emptyMore)));
        g.append(h("b", "", x.name || tt("axis", x.axis)), d);
      }
      main.append(g);
    }
  }

  async function results(my, query) {
    const r = await ask("search", { query: query }); if (my !== ticket) return;
    const main = frame([{ text: WT.search_button }], query);
    main.append(h("h2", "", tt("results", query, r.total)));
    if (!r.hits.length) main.append(h("p", "dim", WT.no_results));
    for (const x of r.hits) {
      const b = act("open", undefined, () => go((x.in.space ? "w/s/" : "w/i/") + x.in.uuid));
      const t = h("b", "", x.title + " "); b.append(t, state(x.confirmed), h("span", "", x.space + " › " + x.in.title + (x.in.place.length ? " [" + placeText(x.in.place) + "]" : "")), h("span", "", x.snippet));
      main.append(b);
    }
  }

  async function route() {
    const on = /^#w(\/|$)/.test(location.hash), my = ++ticket;
    document.getElementById("tab-wiki").setAttribute("aria-selected", String(on)); document.getElementById("tab-log").setAttribute("aria-selected", String(!on));
    wiki.hidden = !on; logview.hidden = on; chan.hidden = on;
    if (!on || !session) return;
    const p = location.hash.slice(1).split("/");
    try {
      if (!wiki.childNodes.length) wiki.replaceChildren(h("p", "dim", WT.loading));
      if (p[1] === "s") await space(my, p[2]); else if (p[1] === "i") await item(my, p[2]); else if (p[1] === "q") await results(my, decodeURIComponent(p[2] || "")); else await home(my);
      if (my === ticket && p[1] !== undefined) window.scrollTo(0, 0);
    } catch (e) {
      if (my !== ticket || e.message === "auth") return;
      const main = frame([]); main.append(h("p", "note", WT.failed + ": " + e.message), act("btn", WT.reload, () => void route()));
    }
  }
  document.getElementById("tab-log").addEventListener("click", () => go("")); document.getElementById("tab-wiki").addEventListener("click", () => go("w"));
  window.addEventListener("hashchange", () => void route());
`;
