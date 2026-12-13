// Wiki 저장소(v3.3): <dataDir>/wiki. 목록 파일 없이 시작할 때 폴더를 훑는다 — 파일 하나가 손상돼도 나머지는 멀쩡하다.
//   <제목 (uuid8)>.md    아공간 자신(축 + 약속)
//   <제목 (uuid8)>\      그 아공간의 요소 파일들
//   history\<uuid>.jsonl  고치기 전의 글
// 구별은 항상 파일 안의 UUID로 한다. 파일 이름은 사람이 알아보기 위한 것.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { writeFileAtomic } from "../fsutil.js";
import { plainGuard, type Guard } from "../securityLog.js";
import { Cube, parseCoord } from "./cube.js";
import { checkNode, fileTitle, parseNode, serializeNode } from "./file.js";
import type { WikiAxis, WikiContent, WikiItem, WikiNode, WikiSpace, WikiValue } from "../../shared/wiki.js";

export class WikiError extends Error {
  constructor(readonly code: string, readonly params: object = {}) { super(code); }
}

export interface Author { uuid: string; name: string }
export interface NewContent { title: string; body: string; also?: readonly (readonly number[])[] }
export interface NewAxis { name?: string; note?: string; values?: WikiValue[] }
export interface WikiProblem { file: string; reason: "broken" | "duplicate_uuid" | "same_cell" | "no_space" }
/** 휴지통에 넣는 모양. */
export type WikiBox =
  | { level: "content"; node: string; content: WikiContent }
  | { level: "item"; space: string; node: WikiItem }
  | { level: "space"; node: WikiSpace; items: WikiItem[] };

interface Entry<T extends WikiNode = WikiNode> { node: T; file: string; stamp: string }
interface SpaceEntry extends Entry<WikiSpace> { dir: string; cube: Cube<WikiItem> }
interface ItemEntry extends Entry<WikiItem> { space: string }

const HISTORY = "history";
const MAX_FILE = 64 * 1024 * 1024;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export class WikiStore {
  private readonly root: string;
  private readonly guard: Guard;
  private spaceMap = new Map<string, SpaceEntry>();
  private itemMap = new Map<string, ItemEntry>();
  private contentMap = new Map<string, string>(); // 글 uuid → 요소·아공간 uuid
  private issues: WikiProblem[] = [];
  /** 아공간마다 파일 이름에 쓰는 uuid 앞 8자의 개수(겹치면 전체를 쓴다). */
  private shorts = new Map<string, number>();

  constructor(opts: { dataDir: string; guard?: Guard }) {
    this.root = path.join(opts.dataDir, "wiki");
    this.guard = opts.guard ?? plainGuard;
    this.reload();
  }

  // ───── 읽기 ─────
  reload(): void {
    this.spaceMap.clear(); this.itemMap.clear(); this.contentMap.clear(); this.shorts.clear(); this.issues = [];
    const top = this.list(this.root);
    for (const f of top.files) {
      const e = this.load(f);
      if (!e) continue;
      if (e.node.kind !== "space") { this.problem(f, "broken"); continue; }
      this.spaceMap.set(e.node.uuid, { ...(e as Entry<WikiSpace>), dir: "", cube: new Cube<WikiItem>(e.node.axes.length) });
    }
    for (const d of top.dirs) {
      if (path.basename(d) === HISTORY) continue;
      const owner = this.ownerOf(d);
      if (!owner || owner.dir) { this.problem(d, "no_space"); continue; }
      owner.dir = d;
      for (const f of this.list(d).files) {
        const e = this.load(f);
        if (!e) continue;
        const at = e.node.kind === "item" ? parseCoord(e.node.at, owner.node.axes.length) : null;
        if (e.node.kind !== "item" || !at) { this.unindex(e.node); this.problem(f, "broken"); continue; }
        this.itemMap.set(e.node.uuid, { ...(e as Entry<WikiItem>), space: owner.node.uuid });
        this.countShort(owner.node.uuid, e.node.uuid, 1);
        if (!owner.cube.add(e.node)) this.problem(f, "same_cell");
      }
    }
    for (const s of this.spaceMap.values()) s.dir ||= path.join(this.root, this.nameOf(s.node));
    // 지난번에 다른 프로그램이 잡고 있어 못 바꾼 이름을 맞춘다
    for (const s of this.spaceMap.values()) this.rename(s);
    for (const i of this.itemMap.values()) this.rename(i);
  }

  private list(dir: string): { files: string[]; dirs: string[] } {
    let all: fs.Dirent[] = [];
    try { all = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* 없음 */ }
    all.sort((a, b) => byText(a.name, b.name));
    return {
      files: all.filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => path.join(dir, e.name)), // 심볼릭 링크는 따라가지 않는다
      dirs: all.filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)),
    };
  }

  private problem(file: string, reason: WikiProblem["reason"]): void {
    this.issues.push({ file: path.relative(this.root, file), reason });
  }

  /** 폴더 이름 끝의 (uuid 앞부분)으로 짝이 되는 아공간을 찾는다. 하나로 정해지지 않으면 없음. */
  private ownerOf(dir: string): SpaceEntry | undefined {
    const id = /\(([0-9a-f-]{8,36})\)$/.exec(path.basename(dir))?.[1];
    const hit = id ? [...this.spaceMap.values()].filter((s) => s.node.uuid.startsWith(id)) : [];
    return hit.length === 1 ? hit[0] : undefined;
  }

  private read(file: string): Entry | null {
    const st = fs.statSync(file);
    const node = st.size <= MAX_FILE ? parseNode(fs.readFileSync(file, "utf8")) : null;
    return node ? { node: this.clean(node), file, stamp: stampOf(st) } : null;
  }

  private load(file: string): Entry | null {
    let e: Entry | null = null;
    try { e = this.read(file); } catch { /* 읽지 못함 */ }
    if (!e) { this.problem(file, "broken"); return null; }
    if (this.node(e.node.uuid, false) || e.node.contents.some((c) => this.contentMap.has(c.uuid))) { this.problem(file, "duplicate_uuid"); return null; }
    this.index(e.node);
    return e;
  }

  /** 디스크 입구: 손으로 고친 파일의 숨은 문자도 요청과 같게 감독한다. */
  private clean<T extends WikiNode>(n: T): T {
    const g = (s: string, field: string, account: string, keepLineBreaks = false) => this.guard(s, { source: "disk", where: "wiki", field, account, keepLineBreaks });
    const label = <L extends { name?: string; note?: string }>(o: L): L => ({ ...o, ...(o.name !== undefined ? { name: g(o.name, "axis", n.uuid) } : {}), ...(o.note !== undefined ? { note: g(o.note, "axis", n.uuid) } : {}) });
    return {
      ...n, title: g(n.title, "title", n.uuid), summary: g(n.summary, "summary", n.uuid),
      ...(n.kind === "space" ? { axes: n.axes.map((a) => ({ ...label(a), values: a.values.map(label) })) } : {}),
      contents: n.contents.map((c) => ({
        ...c, title: g(c.title, "title", c.by), byName: g(c.byName, "byName", c.by), body: g(c.body, "text", c.by, true),
        ...(c.confirmed ? { confirmed: { ...c.confirmed, how: g(c.confirmed.how, "confirmed", c.confirmed.by), byName: g(c.confirmed.byName, "byName", c.confirmed.by) } } : {}),
      })),
    };
  }

  private index(n: WikiNode): void { for (const c of n.contents) this.contentMap.set(c.uuid, n.uuid); }
  private unindex(n: WikiNode): void { for (const c of n.contents) this.contentMap.delete(c.uuid); }

  problems(): readonly WikiProblem[] { return this.issues; }

  spaces(): WikiSpace[] {
    return [...this.spaceMap.values()].map((s) => s.node).sort((a, b) => byText(a.title, b.title) || byText(a.uuid, b.uuid));
  }

  space(uuid: string): WikiSpace | undefined { return this.node(uuid)?.kind === "space" ? this.spaceMap.get(uuid)!.node : undefined; }

  items(space: string): WikiItem[] {
    return [...this.itemMap.values()].filter((i) => i.space === space).map((i) => i.node).sort((a, b) => {
      for (let k = 0; k < Math.max(a.at.length, b.at.length); k++) if ((a.at[k] ?? 0) !== (b.at[k] ?? 0)) return (a.at[k] ?? 0) - (b.at[k] ?? 0);
      return byText(a.title, b.title) || byText(a.uuid, b.uuid);
    });
  }

  cube(space: string): Cube<WikiItem> { return this.mustSpace(space).cube; }

  /** 요소·아공간. 파일이 밖에서 바뀌었으면 다시 읽는다. */
  node(uuid: string, fresh = true): WikiNode | undefined {
    const e = this.entry(uuid);
    if (e && fresh) this.refresh(e);
    return this.entry(uuid)?.node;
  }

  spaceOf(item: string): string | undefined { return this.itemMap.get(item)?.space; }

  content(uuid: string): { node: WikiNode; content: WikiContent } | undefined {
    const owner = this.contentMap.get(uuid);
    const node = owner === undefined ? undefined : this.node(owner);
    const content = node?.contents.find((c) => c.uuid === uuid);
    return node && content ? { node, content } : undefined;
  }

  private entry(uuid: string): SpaceEntry | ItemEntry | undefined { return this.spaceMap.get(uuid) ?? this.itemMap.get(uuid); }

  /** 메모장 등으로 파일이 바뀌었으면 메모리에 반영한다. 지워졌으면 빼고, 깨졌으면 메모리 것을 두되 broken을 돌려준다. */
  private refresh(e: SpaceEntry | ItemEntry): "ok" | "broken" {
    let st: fs.Stats;
    try { st = fs.statSync(e.file); } catch (x) {
      if ((x as NodeJS.ErrnoException).code !== "ENOENT") return "ok"; // 잠깐 잠김
      if (e.node.kind === "item") this.forget(e.node.uuid);
      return e.node.kind === "item" ? "ok" : "broken";
    }
    if (stampOf(st) === e.stamp) return "ok";
    let next: Entry | null = null;
    try { next = this.read(e.file); } catch { /* 아래 broken */ }
    if (!next || next.node.uuid !== e.node.uuid || next.node.kind !== e.node.kind) return "broken";
    if (next.node.kind === "space" && next.node.axes.length < (e.node as WikiSpace).axes.length) return "broken"; // 축은 줄일 수 없다
    if (next.node.contents.some((c) => (this.contentMap.get(c.uuid) ?? e.node.uuid) !== e.node.uuid)) return "broken";
    if (!this.swap(e, next.node)) return "broken";
    e.stamp = next.stamp;
    return "ok";
  }

  /** 메모리의 요소를 새 것으로 바꾼다. 좌표가 다른 요소와 겹치면 false. */
  private swap(e: SpaceEntry | ItemEntry, node: WikiNode): boolean {
    if (node.kind === "item") {
      const cube = this.spaceMap.get((e as ItemEntry).space)!.cube;
      if (!parseCoord(node.at, cube.dims)) return false;
      if (!cube.move(node.uuid, node) && cube.get(e.node.kind === "item" ? e.node.at : [])?.uuid === node.uuid) return false;
      // 같은 칸에 겹쳐 있던 요소(cube 밖)는 빈 칸으로 옮기면 들어온다
      if (cube.get(node.at) === undefined) cube.add(node);
    } else (e as SpaceEntry).cube.extend(node.axes.length);
    this.unindex(e.node);
    e.node = node;
    this.index(node);
    return true;
  }

  private forget(uuid: string): void {
    const e = this.entry(uuid);
    if (!e) return;
    this.unindex(e.node);
    if (e.node.kind === "item") { this.spaceMap.get((e as ItemEntry).space)?.cube.remove(uuid); this.itemMap.delete(uuid); this.countShort((e as ItemEntry).space, uuid, -1); }
    else this.spaceMap.delete(uuid);
  }

  /** 글의 옛 모습(고치기 전 순서대로). */
  history(content: string): WikiContent[] {
    const owner = this.contentMap.get(content);
    if (owner === undefined) return [];
    let raw = "";
    try { raw = fs.readFileSync(this.historyFile(owner), "utf8"); } catch { return []; }
    return raw.split("\n").flatMap((l) => {
      try {
        const c = JSON.parse(l) as WikiContent;
        if (c?.uuid !== content) return [];
        const n = checkNode({ kind: "item", uuid: owner, rev: 1, title: "", summary: "", at: [], contents: [c] });
        return n ? [...this.clean(n).contents] : [];
      } catch { return []; }
    });
  }

  private historyFile(node: string): string { return path.join(this.root, HISTORY, `${node}.jsonl`); }

  /** 되살릴 길이 없어진 것들의 옛 글도 지운다(휴지통 비운 뒤). */
  dropHistory(nodes: Iterable<string>): void {
    for (const n of nodes) if (!this.entry(n)) { try { fs.rmSync(this.historyFile(n), { force: true }); } catch { /* 다음에 */ } }
  }

  // ───── 쓰기: 파일에 먼저 쓰고, 성공해야 메모리를 바꾼다 ─────
  private countShort(space: string, item: string, d: number): void {
    const k = space + item.slice(0, 8);
    this.shorts.set(k, (this.shorts.get(k) ?? 0) + d);
  }

  private nameOf(n: WikiNode, space = this.itemMap.get(n.uuid)?.space): string {
    const short = n.uuid.slice(0, 8);
    const same = n.kind === "space"
      ? [...this.spaceMap.keys()].filter((u) => u !== n.uuid && u.startsWith(short)).length
      : (this.shorts.get(space + short) ?? 0) - (this.itemMap.has(n.uuid) ? 1 : 0);
    return `${fileTitle(n.title)} (${same > 0 ? n.uuid : short})`;
  }

  private write(file: string, n: WikiNode): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, serializeNode(n));
    return stampOf(fs.statSync(file));
  }

  /** 제목에 맞게 파일(아공간이면 폴더도) 이름을 바꾼다. 실패하면 옛 이름으로 둔다 — 다음 시작 때 다시. */
  private rename(e: SpaceEntry | ItemEntry): void {
    const name = this.nameOf(e.node);
    const move = (from: string, to: string): string => {
      if (from === to) return from;
      try {
        if (fs.existsSync(from)) { if (fs.existsSync(to)) return from; fs.renameSync(from, to); }
        return to;
      } catch { return from; }
    };
    e.file = move(e.file, path.join(path.dirname(e.file), `${name}.md`));
    if (!("dir" in e)) return;
    const dir = move(e.dir, path.join(this.root, name));
    if (dir === e.dir) return;
    for (const i of this.itemMap.values()) if (i.space === e.node.uuid) i.file = path.join(dir, path.basename(i.file));
    e.dir = dir;
  }

  /** 고치기 전에 부른다: 밖에서 깨진 파일은 덮어쓰지 않는다. */
  private writable(uuid: string): SpaceEntry | ItemEntry {
    const e = this.entry(uuid);
    if (e && this.refresh(e) === "broken") throw new WikiError("wiki_file_broken", { file: path.relative(this.root, e.file) });
    const now = this.entry(uuid);
    if (!now) throw new WikiError("wiki_not_found", { id: uuid });
    return now;
  }

  private mustSpace(uuid: string): SpaceEntry {
    const s = this.spaceMap.get(uuid);
    if (!s) throw new WikiError("wiki_space_missing", { id: uuid });
    return s;
  }

  private replace<T extends WikiNode>(e: SpaceEntry | ItemEntry, node: T): T {
    e.stamp = this.write(e.file, node);
    this.swap(e, node);
    this.rename(e);
    return node;
  }

  private fresh(c: NewContent, by: Author, how?: string): WikiContent {
    const at = Date.now();
    return { uuid: randomUUID(), rev: 1, title: c.title, body: c.body, by: by.uuid, byName: by.name, at, ...(how !== undefined ? { confirmed: { how, by: by.uuid, byName: by.name, at } } : {}), ...(c.also?.length ? { also: c.also } : {}) };
  }

  private axis(a: NewAxis): WikiAxis {
    return { id: randomUUID(), ...(a.name ? { name: a.name } : {}), ...(a.note ? { note: a.note } : {}), values: (a.values ?? []).map((v) => ({ ...(v.name ? { name: v.name } : {}), ...(v.note ? { note: v.note } : {}) })) };
  }

  private putSpace(node: WikiSpace): void {
    const name = this.nameOf(node);
    const file = path.join(this.root, `${name}.md`);
    const stamp = this.write(file, node);
    this.spaceMap.set(node.uuid, { node, file, stamp, dir: path.join(this.root, name), cube: new Cube<WikiItem>(node.axes.length) });
    this.index(node);
  }

  private putItem(space: string, node: WikiItem): void {
    const s = this.mustSpace(space);
    const taken = s.cube.get(node.at);
    if (taken) throw new WikiError("wiki_cell_taken", { title: taken.title, id: taken.uuid });
    const file = path.join(s.dir, `${this.nameOf(node, space)}.md`);
    const stamp = this.write(file, node);
    this.itemMap.set(node.uuid, { node, file, stamp, space });
    this.countShort(space, node.uuid, 1);
    s.cube.add(node);
    this.index(node);
  }

  createSpace(x: { title: string; summary: string; axes: NewAxis[]; promise: NewContent; view?: readonly number[] }, by: Author): WikiSpace {
    if (!x.promise.title.trim() || !x.promise.body.trim()) throw new WikiError("wiki_promise_required");
    const node: WikiSpace = { kind: "space", uuid: randomUUID(), rev: 1, title: x.title, summary: x.summary, axes: x.axes.map((a) => this.axis(a)), ...(x.view ? { view: x.view } : {}), contents: [this.fresh(x.promise, by)] };
    this.putSpace(node);
    return node;
  }

  /** 축을 뒤에 붙인다. 요소 파일은 건드리지 않는다(없는 축 = 0번). */
  extendAxes(space: string, axes: NewAxis[]): WikiSpace {
    if (!axes.length) throw new WikiError("wiki_axes_empty");
    this.mustSpace(space);
    const e = this.writable(space) as SpaceEntry;
    return this.replace(e, { ...e.node, rev: e.node.rev + 1, axes: [...e.node.axes, ...axes.map((a) => this.axis(a))] });
  }

  /** 축에 새 값(이름과 뜻)을 올린다. */
  addValues(space: string, values: { axis: number; name: string; note: string }[]): WikiSpace {
    this.mustSpace(space);
    const e = this.writable(space) as SpaceEntry;
    return this.replace(e, { ...e.node, rev: e.node.rev + 1, axes: e.node.axes.map((a, i) => ({ ...a, values: [...a.values, ...values.filter((v) => v.axis === i).map((v) => ({ name: v.name, note: v.note }))] })) });
  }

  createItem(space: string, at: readonly number[], x: { title: string; summary: string }, content: NewContent, by: Author, how?: string): WikiItem {
    const s = this.mustSpace(space);
    const coord = parseCoord(at, s.node.axes.length);
    if (!coord) throw new WikiError("wiki_coord_invalid", { dims: s.node.axes.length });
    const node: WikiItem = { kind: "item", uuid: randomUUID(), rev: 1, title: x.title, summary: x.summary, at: coord, contents: [this.fresh(content, by, how)] };
    this.putItem(space, node);
    return node;
  }

  addContent(node: string, content: NewContent, by: Author, how?: string): WikiContent {
    const e = this.writable(node);
    const c = this.fresh(content, by, how);
    this.replace(e, { ...e.node, contents: [...e.node.contents, c] });
    return c;
  }

  /** 글 고치기. confirmed: 문자열 = 확인함(무엇을 해 봤는지), null = 확인 취소, 생략 = 본문이 바뀌면 풀리고 아니면 그대로. */
  editContent(uuid: string, rev: number, x: { title?: string; body?: string; confirmed?: string | null; also?: readonly (readonly number[])[] }, by: Author): WikiContent {
    const owner = this.contentMap.get(uuid);
    if (owner === undefined) throw new WikiError("wiki_not_found", { id: uuid });
    const e = this.writable(owner);
    const old = e.node.contents.find((c) => c.uuid === uuid);
    if (!old) throw new WikiError("wiki_not_found", { id: uuid });
    if (old.rev !== rev) throw new WikiError("wiki_rev_conflict", { rev: old.rev });
    const { confirmed: was, also: had, ...rest } = old;
    const also = x.also ?? had;
    const touched = (x.title !== undefined && x.title !== old.title) || (x.body !== undefined && x.body !== old.body);
    const confirmed = typeof x.confirmed === "string" ? { how: x.confirmed, by: by.uuid, byName: by.name, at: Date.now() }
      : x.confirmed === null || (x.body !== undefined && x.body !== old.body) ? undefined : was;
    const next: WikiContent = {
      ...rest, rev: old.rev + 1, title: x.title ?? old.title, body: x.body ?? old.body,
      ...(touched ? { by: by.uuid, byName: by.name, at: Date.now() } : {}), // 확인 표시만 바꾸면 쓴 사람은 그대로
      ...(confirmed ? { confirmed } : {}), ...(also?.length ? { also } : {}),
    };
    this.keep(owner, old);
    this.replace(e, { ...e.node, contents: e.node.contents.map((c) => (c.uuid === uuid ? next : c)) });
    return next;
  }

  private keep(owner: string, old: WikiContent): void {
    const f = this.historyFile(owner);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, `\n${JSON.stringify(old)}`); // 앞에 줄바꿈: 쓰다 끊긴 줄에 붙지 않게
  }

  /** 요소·아공간의 제목·설명·좌표. */
  editNode(uuid: string, rev: number, x: { title?: string; summary?: string; at?: readonly number[]; view?: readonly number[] }): WikiNode {
    const e = this.writable(uuid);
    if (e.node.rev !== rev) throw new WikiError("wiki_rev_conflict", { rev: e.node.rev });
    const base = { rev: rev + 1, title: x.title ?? e.node.title, summary: x.summary ?? e.node.summary };
    if (x.at === undefined) return this.replace(e, { ...e.node, ...base, ...(x.view && e.node.kind === "space" ? { view: x.view } : {}) });
    if (e.node.kind !== "item") throw new WikiError("wiki_coord_invalid", { dims: 0 });
    const cube = this.mustSpace((e as ItemEntry).space).cube;
    const at = parseCoord(x.at, cube.dims);
    if (!at) throw new WikiError("wiki_coord_invalid", { dims: cube.dims });
    const taken = cube.get(at);
    if (taken && taken.uuid !== uuid) throw new WikiError("wiki_cell_taken", { title: taken.title, id: taken.uuid });
    return this.replace(e, { ...e.node, ...base, at });
  }

  // ───── 휴지통 ─────
  pack(uuid: string): WikiBox | null {
    const c = this.content(uuid);
    if (c) return { level: "content", node: c.node.uuid, content: c.content };
    const n = this.node(uuid);
    if (!n) return null;
    if (n.kind === "item") return { level: "item", space: this.spaceOf(uuid)!, node: n };
    return { level: "space", node: n, items: this.items(uuid) };
  }

  /** 파일에서 뺀다. 두 번 불러도 같다(꺼졌다 다시 할 때). 읽지 못한 파일은 남긴다. */
  drop(uuid: string): void {
    const owner = this.contentMap.get(uuid);
    if (owner !== undefined) {
      const e = this.writable(owner);
      this.replace(e, { ...e.node, contents: e.node.contents.filter((c) => c.uuid !== uuid) });
      return;
    }
    const e = this.entry(uuid);
    if (!e) return;
    if ("dir" in e) {
      for (const i of [...this.itemMap.values()]) if (i.space === uuid) this.drop(i.node.uuid);
      try { fs.rmdirSync(e.dir); } catch { /* 없거나, 읽지 못한 파일이 남아 있음 */ }
    }
    fs.rmSync(e.file, { force: true });
    this.forget(uuid);
  }

  /** 휴지통에서 되돌린다. 이미 있으면 건너뛴다. 자리가 없으면 아무것도 바꾸지 않고 던진다. */
  unpack(x: unknown): void {
    const b = x as { level?: unknown; node?: unknown; content?: unknown; space?: unknown; items?: unknown } | null;
    const bad = new WikiError("wiki_file_broken", { file: "" });
    if (b?.level === "content") {
      if (typeof b.node !== "string") throw bad;
      const probe = checkNode({ kind: "item", uuid: b.node, rev: 1, title: "", summary: "", at: [], contents: [b.content] });
      if (!probe) throw bad;
      const [c] = this.clean(probe).contents;
      if (this.contentMap.has(c.uuid)) return;
      if (!this.entry(b.node)) throw new WikiError("wiki_item_missing");
      const e = this.writable(b.node);
      this.replace(e, { ...e.node, contents: [...e.node.contents, c].sort((p, q) => p.at - q.at) });
      return;
    }
    const node = checkNode(b?.node);
    if (b?.level === "item" && node?.kind === "item" && typeof b.space === "string") {
      if (this.entry(node.uuid)) return;
      this.mustSpace(b.space);
      this.putItem(b.space, this.clean(node));
      return;
    }
    if (b?.level === "space" && node?.kind === "space" && Array.isArray(b.items)) {
      const items = b.items.map(checkNode);
      if (!items.every((i): i is WikiItem => i?.kind === "item" && parseCoord(i.at, node.axes.length) !== null)) throw bad;
      if (!this.entry(node.uuid)) this.putSpace(this.clean(node));
      for (const i of items) if (!this.entry(i.uuid)) { try { this.putItem(node.uuid, this.clean(i)); } catch (e) { if (!(e instanceof WikiError)) throw e; } }
      return;
    }
    throw bad;
  }
}

function stampOf(st: fs.Stats): string { return `${st.mtimeMs}:${st.size}`; }
