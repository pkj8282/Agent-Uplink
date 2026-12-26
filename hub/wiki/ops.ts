// Wiki 명령(v3.3). server.ts는 켜짐·로그인만 확인하고 여기로 넘긴다. 입력은 AI가 만든 값이라 전부 검사한다.
import { WikiError, type Author, type NewAxis, type NewContent, type WikiStore } from "./store.js";
import { fold, searchWiki } from "./search.js";
import type { Where } from "./cube.js";
import { MAX_STORED_TEXT_LENGTH, MAX_TEXT_LENGTH } from "../../shared/protocol.js";
import {
  WIKI_ALSO_MAX, WIKI_LINKS_MAX, WIKI_NOTE_MAX, WIKI_PAGE, WIKI_PROMISE_CHARS, WIKI_READ_CHARS, WIKI_READ_IDS_MAX, WIKI_SUMMARY_MAX, WIKI_TITLE_MAX,
  type WikiAxis, type WikiContent, type WikiContentInfo, type WikiCount, type WikiHome, type WikiItem, type WikiLink, type WikiNear, type WikiNode, type WikiPart, type WikiPlace, type WikiReply, type WikiSpace, type WikiValue,
} from "../../shared/wiki.js";

type Req = Record<string, unknown>;
export interface WikiCaller extends Author {
  /** 연결 하나(세션). 약속을 본 적이 있는지를 여기에 매단다. */
  session: object;
  allowDelete: boolean;
  /** Wiki 글 하나 지우기(대상별 삭제 권한 wikiEntry, 지우기 2단계). 없으면 허용(옛 동작). */
  allowEntryDelete?: boolean;
}
export interface WikiOpsDeps {
  store: WikiStore;
  guard: (s: string, field: string, account: string, keepLineBreaks: boolean) => string;
  /** 휴지통으로(없으면 false). */
  remove: (uuid: string) => boolean;
}

const NEAR_MAX = 5;
/** 이웃을 보여 주는 축의 최대 개수(이웃이 있는 축 먼저). */
const NEAR_AXES = 30;
/** 번호만 쓰던 축에 이름을 붙일 수 있는 가장 큰 번호. */
const NUMBER_FILL = 1000;
const KNOWN_MAX = 50;

const isObj = (v: unknown): v is Req => !!v && typeof v === "object" && !Array.isArray(v);
const key = (s: string) => fold(s).replace(/\s+/g, " ").trim();
const shown = (v: unknown) => String(typeof v === "object" ? "?" : v).slice(0, 80);
const count = (items: readonly WikiItem[]): WikiCount => ({
  items: items.length,
  contents: items.reduce((n, i) => n + i.contents.length, 0),
  confirmed: items.reduce((n, i) => n + i.contents.filter((c) => c.confirmed).length, 0),
});
const trimCoord = (at: readonly number[]): number[] => { let n = at.length; while (n && !at[n - 1]) n--; return at.slice(0, n); };
const sameCell = (a: readonly number[], b: readonly number[]) => trimCoord(a).join() === trimCoord(b).join();
const fits = (at: readonly number[], where: Where) => [...where].every(([a, v]) => v.has(at[a] ?? 0));
const info = (c: WikiContent): WikiContentInfo => ({ uuid: c.uuid, rev: c.rev, title: c.title, confirmed: !!c.confirmed });

export class WikiOps {
  /** 세션 → 그 세션이 본문까지 본 약속 글(uuid:rev)과 축 모양. */
  private seen = new WeakMap<object, Set<string>>();

  constructor(private readonly d: WikiOpsDeps) {}

  run(op: string, q: Req, who: WikiCaller): WikiReply {
    this.d.store.sync(); // 사람이 폴더에서 고치거나 옮긴 것
    switch (op) {
      case "wiki_explore": return this.explore(q, who);
      case "wiki_search": return this.search(q);
      case "wiki_read": return this.read(q, who);
      case "wiki_add": return this.add(q, who);
      case "wiki_edit": return this.edit(q, who);
      case "wiki_space": return this.space(q, who);
      case "wiki_delete": return this.remove(q, who);
      default: throw new WikiError("wiki_not_found", { id: shown(op) });
    }
  }

  // ───── 입력 검사 ─────
  private line(v: unknown, field: string, max: number, who: Author, need = true): string {
    if (v === undefined && !need) return "";
    const s = typeof v === "string" ? this.d.guard(v.trim(), field, who.uuid, false) : null;
    if (s === null || (need && !s) || [...s].length > max) throw new WikiError("wiki_text_invalid", { field, max });
    return s;
  }

  private body(v: unknown, who: Author): string {
    const s = typeof v === "string" && v.length <= MAX_TEXT_LENGTH ? this.d.guard(v, "text", who.uuid, true) : "";
    if (!s.trim() || s.length > MAX_STORED_TEXT_LENGTH) throw new WikiError("wiki_text_invalid", { field: "body", max: MAX_TEXT_LENGTH });
    return s;
  }

  private offset(v: unknown): number {
    return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;
  }

  // ───── 축과 좌표 ─────
  private axis(space: { axes: readonly WikiAxis[] }, v: unknown): number {
    const want = typeof v === "string" ? key(v) : "";
    const named = want ? space.axes.findIndex((a) => a.name !== undefined && key(a.name) === want) : -1;
    if (named >= 0) return named;
    const n = typeof v === "number" ? v : /^\d{1,9}$/.test(want) ? Number(want) : -1;
    if (Number.isSafeInteger(n) && n >= 0 && n < space.axes.length) return n;
    throw new WikiError("wiki_unknown_axis", { name: shown(v), known: space.axes.slice(0, KNOWN_MAX).map((a, i) => a.name ?? String(i)).join(", ") });
  }

  /** 축 값(이름이나 번호) → 번호. 이름이 있는 축에서는 등록된 값만 된다. */
  private value(axis: WikiAxis, index: number, v: unknown): number {
    if (typeof v === "string") {
      const want = key(v);
      const i = want ? axis.values.findIndex((x) => x.name !== undefined && key(x.name) === want) : -1;
      if (i >= 0) return i;
      if (/^\d{1,10}$/.test(want)) return this.value(axis, index, Number(want));
    } else if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v < 2 ** 31) {
      // 값 이름이 숫자인 축(장·버전·연도)에서는 번호가 아니라 이름으로 본다
      const i = axis.values.findIndex((x) => x.name !== undefined && key(x.name) === String(v));
      if (i >= 0) return i;
      if (v < axis.values.length || !axis.values.some((x) => x.name !== undefined)) return v;
    }
    throw new WikiError("wiki_unknown_value", {
      axis: axis.name ?? String(index), value: shown(v),
      known: axis.values.slice(0, KNOWN_MAX).map((x, i) => x.name ?? String(i)).join(", ") + (axis.values.length > KNOWN_MAX ? " …" : ""),
    });
  }

  private coord(axes: readonly WikiAxis[], v: unknown): number[] {
    if (!Array.isArray(v) || v.length > axes.length) throw new WikiError("wiki_coord_invalid", { dims: axes.length });
    return v.map((x, i) => this.value(axes[i], i, x));
  }

  private where(space: WikiSpace, v: unknown): Where {
    const out = new Map<number, Set<number>>();
    if (v === undefined) return out;
    if (!isObj(v)) throw new WikiError("wiki_where_invalid");
    for (const [k, list] of Object.entries(v)) {
      const i = this.axis(space, k);
      const values = (Array.isArray(list) ? list : [list]).slice(0, 1000).map((x) => this.value(space.axes[i], i, x));
      if (!values.length) throw new WikiError("wiki_where_invalid");
      out.set(i, new Set([...(out.get(i) ?? []), ...values]));
    }
    return out;
  }

  private place(axes: readonly WikiAxis[], at: readonly number[], only?: readonly number[]): WikiPlace[] {
    const out: WikiPlace[] = [];
    for (const axis of only ?? axes.keys()) {
      const value = at[axis] ?? 0, a = axes[axis], label = a.values[value]?.name;
      // 축이 아주 많을 때 답이 길어지지 않게, 축에도 값에도 이름이 없고 0인 자리는 생략한다(0 = 안 적은 것)
      if (!only && value === 0 && label === undefined && a.name === undefined) continue;
      out.push({ axis, ...(a.name !== undefined ? { name: a.name } : {}), value, ...(label !== undefined ? { label } : {}) });
    }
    return out;
  }

  // ───── 약속 ─────
  private axesKey(s: WikiSpace): string {
    return `${s.uuid}/${s.axes.length}`; // 축이 늘면 좌표의 뜻이 달라지므로 다시 보여 준다
  }

  private knows(s: WikiSpace, who: WikiCaller): boolean {
    const seen = this.seen.get(who.session);
    return !!seen?.has(this.axesKey(s)) && s.contents.every((c) => seen.has(`${c.uuid}:${c.rev}`));
  }

  private saw(who: WikiCaller, keys: string[]): void {
    const seen = this.seen.get(who.session) ?? new Set<string>();
    this.seen.set(who.session, seen);
    for (const k of keys) seen.add(k);
  }

  private sawAll(s: WikiSpace, who: WikiCaller): void {
    this.saw(who, [this.axesKey(s), ...s.contents.map((c) => `${c.uuid}:${c.rev}`)]);
  }

  /** 약속을 보여 준다. 길어서 제목만 준 글은 본 것으로 치지 않는다(wiki_read로 읽으면 된다). */
  private promise(s: WikiSpace, who: WikiCaller): WikiContentInfo[] {
    const whole = s.contents.reduce((n, c) => n + c.body.length, 0) <= WIKI_PROMISE_CHARS;
    if (whole) this.sawAll(s, who);
    else this.saw(who, [this.axesKey(s)]);
    return s.contents.map((c) => ({ ...info(c), ...(whole ? { body: c.body } : {}) }));
  }

  // ───── 찾기 ─────
  private node(id: unknown): WikiNode {
    const n = typeof id === "string" ? this.d.store.node(id) : undefined;
    if (!n) throw new WikiError("wiki_not_found", { id: shown(id) });
    return n;
  }

  private spaceNode(id: unknown): WikiSpace {
    const s = typeof id === "string" ? this.d.store.space(id) : undefined;
    if (!s) throw new WikiError("wiki_space_missing", { id: shown(id) });
    return s;
  }

  /** 요소가 든 아공간(아공간이면 자신). */
  private home(n: WikiNode): WikiSpace {
    return n.kind === "space" ? n : this.spaceNode(this.d.store.spaceOf(n.uuid));
  }

  private placeOf(n: WikiNode): WikiHome {
    return { uuid: n.uuid, title: n.title, ...(n.kind === "item" ? { place: this.place(this.home(n).axes, n.at) } : { place: [], space: true as const }) };
  }

  private itemsIn(s: WikiSpace, where: Where): WikiItem[] {
    return this.d.store.items(s.uuid).filter((i) => fits(i.at, where));
  }

  /** 아공간의 바로가기 전부. 자기 칸을 가리키는 것(글을 옮긴 뒤 등)은 뺀다. */
  private linksOf(s: WikiSpace): { at: readonly number[]; item: WikiItem; content: WikiContent }[] {
    return this.d.store.items(s.uuid).flatMap((item) => item.contents.flatMap((content) =>
      (content.also ?? []).filter((at) => at.length <= s.axes.length && !sameCell(at, item.at)).map((at) => ({ at, item, content }))));
  }

  private link(s: WikiSpace, l: { at: readonly number[]; item: WikiItem; content: WikiContent }): WikiLink {
    return { uuid: l.content.uuid, title: l.content.title, confirmed: !!l.content.confirmed, place: this.place(s.axes, l.at), in: this.placeOf(l.item) };
  }

  /** 바로가기를 둘 칸들. 글이 있는 칸·겹치는 칸은 뺀다. */
  private also(axes: readonly WikiAxis[], home: readonly number[], v: unknown): number[][] {
    if (!Array.isArray(v) || v.length > WIKI_ALSO_MAX) throw new WikiError("wiki_also_invalid", { max: WIKI_ALSO_MAX });
    const out: number[][] = [];
    for (const x of v) {
      const at = trimCoord(this.coord(axes, x));
      if (!sameCell(at, home) && !out.some((o) => sameCell(o, at))) out.push(at);
    }
    return out;
  }

  private viewAxes(s: { axes: readonly WikiAxis[] }, v: unknown): number[] {
    if (!Array.isArray(v) || !v.length || v.length > 2) throw new WikiError("wiki_where_invalid");
    const out = v.map((a) => this.axis(s, a));
    if (new Set(out).size !== out.length) throw new WikiError("wiki_where_invalid");
    return out;
  }

  private explore(q: Req, who: WikiCaller): WikiReply {
    const { store } = this.d;
    if (q.uuid === undefined) {
      return {
        type: "spaces", problems: store.problems().length,
        spaces: store.spaces().map((s) => ({ uuid: s.uuid, title: s.title, summary: s.summary, axes: [...s.axes], ...count(store.items(s.uuid)) })),
      };
    }
    const n = this.node(q.uuid);
    if (n.kind === "space") return this.spaceView(n, q, who);
    const s = this.home(n);
    return {
      type: "item", uuid: n.uuid, rev: n.rev, title: n.title, summary: n.summary, place: this.place(s.axes, n.at),
      space: { uuid: s.uuid, title: s.title }, contents: n.contents.map(info),
      links: this.linksOf(s).filter((l) => sameCell(l.at, n.at)).slice(0, WIKI_LINKS_MAX).map((l) => this.link(s, l)), ...this.near(s, n),
    };
  }

  private spaceView(s: WikiSpace, q: Req, who: WikiCaller): WikiReply & { type: "space" } {
    const where = this.where(s, q.where);
    const offset = this.offset(q.offset);
    // 원래 글이 이 결과에 같이 나오면 바로가기는 또 보여 주지 않는다
    const links = this.linksOf(s).filter((l) => fits(l.at, where) && !fits(l.item.at, where));
    const base = {
      type: "space" as const, links: offset ? [] : links.slice(0, WIKI_LINKS_MAX).map((l) => this.link(s, l)), linksMore: Math.max(0, links.length - WIKI_LINKS_MAX), uuid: s.uuid, rev: s.rev, title: s.title, summary: s.summary, axes: [...s.axes], ...(s.view ? { view: [...s.view] } : {}),
      promise: this.promise(s, who), problems: this.d.store.problems().length, offset,
    };
    if (q.group !== undefined) {
      if (!Array.isArray(q.group)) throw new WikiError("wiki_where_invalid");
      const axes = [...new Set(q.group.map((a) => this.axis(s, a)))];
      const groups = this.d.store.cube(s.uuid).group(axes, where).map((g) => ({ ...g, links: new Set<string>() }));
      const spot = new Map(groups.map((g) => [g.at.join(), g]));
      for (const l of this.linksOf(s)) {
        if (!fits(l.at, where)) continue;
        const at = axes.map((a) => l.at[a] ?? 0), k = at.join();
        if (fits(l.item.at, where) && axes.every((a, i) => (l.item.at[a] ?? 0) === at[i])) continue; // 원래 글이 같은 묶음에 있다
        let g = spot.get(k);
        if (!g) { g = { at, items: [], links: new Set() }; spot.set(k, g); groups.push(g); } // 바로가기만 있는 칸
        g.links.add(l.content.uuid);
      }
      groups.sort((a, b) => { const i = a.at.findIndex((v, n) => v !== b.at[n]); return i < 0 ? 0 : a.at[i] - b.at[i]; });
      return {
        ...base, total: groups.length, items: [],
        groups: groups.slice(offset, offset + WIKI_PAGE).map((g) => {
          const at: number[] = [];
          axes.forEach((a, i) => { at[a] = g.at[i]; });
          return { place: this.place(s.axes, at, axes), ...count(g.items), links: g.links.size };
        }),
      };
    }
    const items = this.itemsIn(s, where);
    const here = new Map<string, Set<string>>();
    for (const l of this.linksOf(s)) { const k = trimCoord(l.at).join(); here.set(k, (here.get(k) ?? new Set()).add(l.content.uuid)); }
    return {
      ...base, total: items.length,
      items: items.slice(offset, offset + WIKI_PAGE).map((i) => {
        const { contents, confirmed } = count([i]);
        return { uuid: i.uuid, title: i.title, summary: i.summary, place: this.place(s.axes, i.at), contents, confirmed, links: here.get(i.at.join())?.size ?? 0 };
      }),
    };
  }

  /** 한 축만 다른 요소와 빈 값. 번호만 쓰는 축은 빈 값을 알 수 없으므로 있는 것만. */
  private near(s: WikiSpace, n: WikiItem): { near: WikiNear[]; nearMore: number } {
    const found = this.d.store.cube(s.uuid).neighbors(n.at);
    const rows: WikiNear[] = [];
    let nearMore = 0;
    const axes = [...found.keys(), ...s.axes.keys()];
    for (const axis of new Set(axes)) {
      const a = s.axes[axis], items = found.get(axis) ?? [];
      const used = new Set([n.at[axis] ?? 0, ...items.map((i) => i.at[axis] ?? 0)]);
      const gaps = a.values.length - [...used].filter((v) => v < a.values.length).length;
      if (!items.length && gaps <= 0) continue;
      if (rows.length >= NEAR_AXES) {
        nearMore++;
        continue;
      }
      const empty: number[] = [];
      for (let v = 0; v < a.values.length && empty.length < NEAR_MAX; v++) if (!used.has(v)) empty.push(v);
      const named = (value: number) => ({ value, ...(a.values[value]?.name !== undefined ? { label: a.values[value].name } : {}) });
      rows.push({
        axis, ...(a.name !== undefined ? { name: a.name } : {}),
        items: items.slice(0, NEAR_MAX).map((i) => ({ uuid: i.uuid, title: i.title, ...named(i.at[axis] ?? 0) })), more: Math.max(0, items.length - NEAR_MAX),
        empty: empty.map(named), emptyMore: Math.max(0, gaps - empty.length),
      });
    }
    return { near: rows.sort((x, y) => x.axis - y.axis), nearMore };
  }

  private search(q: Req): WikiReply {
    const { store } = this.d;
    if (typeof q.query !== "string" || !q.query.trim() || q.query.length > 1000) throw new WikiError("wiki_text_invalid", { field: "query", max: 1000 });
    if (q.space === undefined && q.where !== undefined) throw new WikiError("wiki_where_needs_space");
    let nodes: WikiNode[];
    if (q.space === undefined) nodes = store.spaces().flatMap((s) => [s, ...store.items(s.uuid)]);
    else {
      const s = this.spaceNode(q.space);
      const where = this.where(s, q.where);
      // 바로가기가 맞는 칸에 있으면 그 글도 찾는다(요소의 다른 글은 빼고)
      nodes = !where.size ? [s, ...store.items(s.uuid)] : store.items(s.uuid).flatMap((i) => {
        if (fits(i.at, where)) return [i];
        const contents = i.contents.filter((c) => c.also?.some((at) => fits(at, where)));
        return contents.length ? [{ ...i, contents }] : [];
      });
    }
    const r = searchWiki(nodes, q.query);
    return {
      type: "search", words: r.words, total: r.total,
      hits: r.hits.map((h) => ({ uuid: h.content.uuid, title: h.content.title, confirmed: !!h.content.confirmed, matched: h.matched, snippet: h.snippet, in: this.placeOf(h.node), space: this.home(h.node).title })),
    };
  }

  private part(node: WikiNode, c: WikiContent): WikiPart {
    return {
      uuid: c.uuid, rev: c.rev, title: c.title, body: c.body, byName: c.byName, at: c.at,
      ...(c.confirmed ? { confirmed: { how: c.confirmed.how, byName: c.confirmed.byName, at: c.confirmed.at } } : {}), in: this.placeOf(node),
      ...(c.also?.length && node.kind === "item" ? { also: c.also.map((at) => this.place(this.home(node).axes, at)) } : {}),
    };
  }

  private read(q: Req, who: WikiCaller): WikiReply {
    const ids = q.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > WIKI_READ_IDS_MAX || !ids.every((x) => typeof x === "string")) throw new WikiError("wiki_ids_invalid", { max: WIKI_READ_IDS_MAX });
    const list: { node: WikiNode; content: WikiContent }[] = [], missing: string[] = [], had = new Set<string>();
    const before = typeof q.before === "number" ? q.before : Infinity;
    for (const id of new Set(ids as string[])) {
      const one = this.d.store.content(id);
      const node = one?.node ?? this.d.store.node(id);
      if (!node) {
        missing.push(shown(id));
        continue;
      }
      // 옛 글은 최근 것부터 — 되돌리려는 것은 대개 바로 앞의 글이다
      const contents = !one ? node.contents : q.history === true ? [one.content, ...this.d.store.history(id).reverse()].filter((c) => c.rev < before) : [one.content];
      for (const content of contents) {
        const k = `${content.uuid}:${content.rev}`;
        if (had.has(k)) continue; // 요소와 그 안의 글을 같이 달라고 해도 한 번만
        had.add(k);
        list.push({ node, content });
      }
    }
    const parts: WikiPart[] = [], rest = new Set<string>();
    let chars = 0, next: number | undefined;
    for (const { node, content: c } of list) {
      // 첫 글은 길어도 준다. 한 번 넘치면 뒤는 모두 나머지로(순서가 뒤섞이지 않게)
      if (rest.size || next !== undefined || (parts.length && chars + c.body.length > WIKI_READ_CHARS)) {
        if (q.history === true && ids.length === 1) next ??= c.rev + 1;
        else rest.add(c.uuid);
        continue;
      }
      chars += c.body.length;
      parts.push(this.part(node, c));
      if (node.kind === "space") this.saw(who, [`${c.uuid}:${c.rev}`]);
    }
    return { type: "read", parts, missing, rest: [...rest], ...(next !== undefined ? { before: next } : {}) };
  }

  // ───── 쓰기 ─────
  private doneContent(what: "content" | "edited", c: WikiContent, owner: string): WikiReply {
    const n = this.node(owner);
    const { uuid, title, place } = this.placeOf(n);
    const also = c.also?.length ? { also: c.also.map((at) => this.place(this.home(n).axes, at)) } : {};
    return { type: "done", what, uuid: c.uuid, rev: c.rev, title: c.title, place, item: { uuid, title }, confirmed: !!c.confirmed, ...also };
  }

  private add(q: Req, who: WikiCaller): WikiReply {
    const { store } = this.d;
    const s = this.spaceNode(q.space);
    if (!this.knows(s, who)) {
      const view = this.spaceView(s, {}, who); // 이 답으로 약속을 본 것이 된다
      throw Object.assign(new WikiError("wiki_promise_first", { title: s.title }), { wiki: { ...view, items: [], total: 0 } });
    }
    const content: NewContent = { title: this.line(q.title, "title", WIKI_TITLE_MAX, who), body: this.body(q.body, who) };
    const how = q.confirmed === undefined ? undefined : this.line(q.confirmed, "confirmed", WIKI_NOTE_MAX, who);
    if (q.at === undefined) {
      if (q.also !== undefined) throw new WikiError("wiki_edit_mismatch"); // 약속은 아공간 전체의 것이라 바로가기가 없다
      const c = store.addContent(s.uuid, content, who, how);
      this.sawAll(this.spaceNode(s.uuid), who);
      return this.doneContent("content", c, s.uuid);
    }
    const values = this.newValues(s, q.newValues, who);
    const axes = s.axes.map((a, i) => ({ ...a, values: values[i] ?? a.values }));
    const at = this.coord(axes, q.at);
    if (q.also !== undefined) content.also = this.also(axes, at, q.also);
    const here = store.cube(s.uuid).get(at);
    const title = here ? "" : this.line(q.itemTitle, "itemTitle", WIKI_TITLE_MAX, who, false);
    const summary = here ? "" : this.line(q.itemSummary, "itemSummary", WIKI_SUMMARY_MAX, who, false);
    if (!here && !title) throw new WikiError("wiki_item_title_required");
    const added = values.some(Boolean);
    if (added) store.setValues(s.uuid, values.map((v, i) => v ?? s.axes[i].values)); // 나머지를 다 확인한 뒤에만
    try {
      if (here) return this.doneContent("content", store.addContent(here.uuid, content, who, how), here.uuid);
      const made = store.createItem(s.uuid, at, { title, summary }, content, who, how);
      return this.doneContent("content", made.contents[0], made.uuid);
    } catch (e) {
      if (added) store.setValues(s.uuid, s.axes.map((a) => a.values)); // 글을 못 썼으면 새 이름도 되돌린다
      throw e;
    }
  }

  /** 새 축 값: 뜻을 같이 적어야 한다. 이미 있는 이름이면 그것을 쓴다. 결과[축] = 새 값까지 넣은 그 축의 값 전부. */
  private newValues(s: WikiSpace, v: unknown, who: Author): (WikiValue[] | undefined)[] {
    const out: (WikiValue[] | undefined)[] = s.axes.map(() => undefined);
    if (v === undefined) return out;
    if (!Array.isArray(v) || v.length > 20 || !v.every(isObj)) throw new WikiError("wiki_note_required");
    for (const x of v) {
      const axis = this.axis(s, x.axis);
      const name = this.line(x.name, "newValues.name", WIKI_TITLE_MAX, who);
      const list = out[axis] ?? [...s.axes[axis].values];
      if (list.some((y) => y.name !== undefined && key(y.name) === key(name))) continue;
      const note = typeof x.note === "string" && x.note.trim() ? this.line(x.note, "newValues.note", WIKI_NOTE_MAX, who) : "";
      if (!note) throw new WikiError("wiki_note_required");
      // 번호만 쓰던 축: 이미 쓰인 번호 뒤에 붙인다(앞 번호에 이름이 붙어 있던 요소의 뜻이 바뀌지 않게)
      const last = this.d.store.items(s.uuid).reduce((m, i) => Math.max(m, i.at[axis] ?? 0), -1);
      if (last >= list.length) {
        if (last > NUMBER_FILL) throw new WikiError("wiki_number_axis", { axis: s.axes[axis].name ?? String(axis) });
        while (list.length <= last) list.push({});
      }
      list.push({ name, note });
      out[axis] = list;
    }
    return out;
  }

  private edit(q: Req, who: WikiCaller): WikiReply {
    const { store } = this.d;
    const rev = typeof q.rev === "number" ? q.rev : -1;
    const has = (...k: string[]) => k.some((x) => q[x] !== undefined);
    const found = typeof q.uuid === "string" ? store.content(q.uuid) : undefined;
    if (found) {
      if (has("summary", "at", "view") || (found.node.kind === "space" && has("also"))) throw new WikiError("wiki_edit_mismatch");
      if (!has("title", "body", "confirmed", "also")) throw new WikiError("wiki_nothing_to_edit");
      const home = this.home(found.node), homeAt = found.node.kind === "item" ? found.node.at : [];
      const knew = found.node.kind === "space" && this.knows(found.node, who);
      if (rev !== found.content.rev) {
        // 지금 글을 같이 돌려준다 — 번호만 알려 주면 읽지 않고 다시 덮기 쉽다
        throw Object.assign(new WikiError("wiki_rev_conflict", { rev: found.content.rev }), { wiki: { type: "read", parts: [this.part(found.node, found.content)], missing: [], rest: [] } satisfies WikiReply });
      }
      const c = store.editContent(found.content.uuid, rev, {
        ...(q.title !== undefined ? { title: this.line(q.title, "title", WIKI_TITLE_MAX, who) } : {}),
        ...(q.body !== undefined ? { body: this.body(q.body, who) } : {}),
        ...(q.confirmed !== undefined ? { confirmed: q.confirmed === null ? null : this.line(q.confirmed, "confirmed", WIKI_NOTE_MAX, who) } : {}),
        ...(q.also !== undefined ? { also: this.also(home.axes, homeAt, q.also) } : {}),
      }, who);
      if (knew) this.sawAll(this.spaceNode(found.node.uuid), who); // 약속을 고친 쪽은 새 약속을 이미 안다
      return this.doneContent("edited", c, found.node.uuid);
    }
    const n = this.node(q.uuid);
    if (has("body", "confirmed", "also") || (n.kind === "space" ? has("at") : has("view"))) throw new WikiError("wiki_edit_mismatch");
    if (!has("title", "summary", "at", "view")) throw new WikiError("wiki_nothing_to_edit");
    const e = store.editNode(n.uuid, rev, {
      ...(q.title !== undefined ? { title: this.line(q.title, "title", WIKI_TITLE_MAX, who) } : {}),
      ...(q.summary !== undefined ? { summary: this.line(q.summary, "summary", WIKI_SUMMARY_MAX, who, false) } : {}),
      ...(q.at !== undefined ? { at: this.coord(this.home(n).axes, q.at) } : {}),
      ...(q.view !== undefined ? { view: this.viewAxes(this.home(n), q.view) } : {}),
    });
    return { type: "done", what: "edited", uuid: e.uuid, rev: e.rev, title: e.title, place: this.placeOf(e).place };
  }

  private axes(v: unknown, had: readonly WikiAxis[], who: Author): NewAxis[] {
    if (!Array.isArray(v)) throw new WikiError("wiki_axes_invalid");
    const once = (set: Set<string>, name: string | undefined) => {
      if (!name) return;
      if (set.has(key(name))) throw new WikiError("wiki_axes_invalid");
      set.add(key(name));
    };
    const label = (o: Req, field: string): { name?: string; note?: string } => ({
      ...(o.name !== undefined ? { name: this.line(o.name, field, WIKI_TITLE_MAX, who) } : {}),
      ...(o.note !== undefined ? { note: this.line(o.note, field, WIKI_NOTE_MAX, who, false) } : {}),
    });
    const names = new Set<string>();
    for (const a of had) once(names, a.name);
    return v.map((a) => {
      if (!isObj(a) || (a.values !== undefined && !Array.isArray(a.values))) throw new WikiError("wiki_axes_invalid");
      const l = label(a, "axes.name");
      once(names, l.name);
      const inner = new Set<string>();
      const values = ((a.values as unknown[] | undefined) ?? []).map((x) => {
        if (typeof x !== "string" && !isObj(x)) throw new WikiError("wiki_axes_invalid");
        const w = label(typeof x === "string" ? { name: x } : x, "axes.values");
        once(inner, w.name);
        return w;
      });
      return { ...l, values };
    });
  }

  private space(q: Req, who: WikiCaller): WikiReply {
    const { store } = this.d;
    if (q.space !== undefined) {
      const s = this.spaceNode(q.space);
      const e = store.extendAxes(s.uuid, this.axes(q.addAxes, s.axes, who));
      return { type: "done", what: "axes", uuid: e.uuid, rev: e.rev, title: e.title };
    }
    const title = this.line(q.title, "title", WIKI_TITLE_MAX, who);
    const summary = this.line(q.summary, "summary", WIKI_SUMMARY_MAX, who, false);
    const axes = this.axes(q.axes ?? [], [], who);
    if (typeof q.promiseTitle !== "string" || !q.promiseTitle.trim() || typeof q.promiseBody !== "string" || !q.promiseBody.trim()) throw new WikiError("wiki_promise_required");
    const promise = { title: this.line(q.promiseTitle, "promiseTitle", WIKI_TITLE_MAX, who), body: this.body(q.promiseBody, who) };
    const view = q.view === undefined ? {} : { view: this.viewAxes({ axes: axes.map((a) => ({ ...a, id: "", values: a.values ?? [] })) }, q.view) };
    const s = store.createSpace({ title, summary, axes, promise, ...view }, who);
    this.sawAll(s, who);
    return { type: "done", what: "space", uuid: s.uuid, rev: s.rev, title: s.title };
  }

  private remove(q: Req, who: WikiCaller): WikiReply {
    const c = typeof q.uuid === "string" ? this.d.store.content(q.uuid) : undefined;
    const n = c ? null : this.node(q.uuid);
    if (c?.node.kind === "space" && c.node.contents.length === 1) throw new WikiError("wiki_promise_required"); // 약속 없는 아공간이 되지 않게
    if (n && !who.allowDelete) throw new WikiError("dev_delete_disabled");
    if (c && who.allowEntryDelete === false) throw new WikiError("dev_delete_disabled");
    const { uuid, title } = c?.content ?? n!;
    if (!this.d.remove(uuid)) throw new WikiError("wiki_not_found", { id: uuid });
    return { type: "done", what: "deleted", uuid, title };
  }
}
