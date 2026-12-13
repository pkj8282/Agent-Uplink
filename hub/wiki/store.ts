// Wiki 저장소(v3.3): <dataDir>/wiki. 목록 파일 없이 시작할 때 폴더를 훑는다 — 파일 하나가 손상돼도 나머지는 멀쩡하다.
//   <제목 (uuid8)>.md    아공간 자신(축 + 약속)
//   <제목 (uuid8)>\      그 아공간의 요소 파일들
//   history\<uuid>.jsonl  고치기 전의 글
// 구별은 항상 파일 안의 UUID로 한다. 파일 이름은 사람이 알아보기 위한 것.
// 원칙: 쓴 글을 조용히 잃지 않는다 — 밖에서 바뀐 파일은 덮어쓰지 않고 합치고, 알 수 없는 파일은 건드리지 않고, 실패하면 옛 상태로 남는다.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isBusy, retryBusy, writeFileAtomic } from "../fsutil.js";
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
export interface WikiProblem { file: string; reason: "broken" | "locked" | "duplicate_uuid" | "same_cell" | "no_space" }
/** 휴지통에 넣는 모양. */
export type WikiBox =
  | { level: "content"; node: string; index?: number; content: WikiContent }
  | { level: "item"; space: string; node: WikiItem }
  | { level: "space"; node: WikiSpace; items: WikiItem[] };

interface Entry<T extends WikiNode = WikiNode> { node: T; file: string; stamp: string }
interface SpaceEntry extends Entry<WikiSpace> { dir: string; cube: Cube<WikiItem> }
interface ItemEntry extends Entry<WikiItem> { space: string }
type AnyEntry = SpaceEntry | ItemEntry;

const HISTORY = "history";
const MAX_FILE = 64 * 1024 * 1024;
const SCAN_MS = 3_000;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const revs = (n: WikiNode) => n.contents.reduce((t, c) => t + c.rev, n.rev);

export class WikiStore {
  private readonly root: string;
  private readonly guard: Guard;
  private readonly scanMs: number;
  private readonly maxFile: number;
  private spaceMap = new Map<string, SpaceEntry>();
  private itemMap = new Map<string, ItemEntry>();
  private contentMap = new Map<string, string>(); // 글 uuid → 요소·아공간 uuid
  private issues: (WikiProblem & { stamp: string })[] = []; // file = 전체 경로
  /** 켜져 있는 동안 밖에서 깨진 파일의 요소(메모리에는 마지막으로 멀쩡했던 글이 있다). */
  private bad = new Set<string>();
  /** 아공간마다 파일 이름에 쓰는 uuid 앞 8자의 개수(겹치면 전체를 쓴다). */
  private shorts = new Map<string, number>();
  private scanned = 0;

  constructor(opts: { dataDir: string; guard?: Guard; scanMs?: number; maxFile?: number }) {
    this.root = path.join(opts.dataDir, "wiki");
    this.guard = opts.guard ?? plainGuard;
    this.scanMs = opts.scanMs ?? SCAN_MS;
    this.maxFile = opts.maxFile ?? MAX_FILE;
    this.reload();
  }

  // ───── 폴더 훑기 ─────
  reload(): void {
    this.spaceMap.clear();
    this.itemMap.clear();
    this.contentMap.clear();
    this.shorts.clear();
    this.bad.clear();
    this.issues = [];
    const top = this.list(this.root);
    for (const e of this.load(top.files, (n) => n.kind === "space")) {
      const s = e as Entry<WikiSpace>;
      this.spaceMap.set(s.node.uuid, { ...s, dir: "", cube: new Cube<WikiItem>(s.node.axes.length) });
    }
    for (const d of top.dirs) {
      const owner = this.ownerOf(d);
      if (!owner || owner.dir) {
        this.problem(d, "no_space");
        continue;
      }
      owner.dir = d;
      for (const e of this.load(this.list(d).files, (n) => n.kind === "item" && parseCoord(n.at, owner.node.axes.length) !== null)) {
        const i = e as Entry<WikiItem>;
        this.itemMap.set(i.node.uuid, { ...i, space: owner.node.uuid });
        this.countShort(owner.node.uuid, i.node.uuid, 1);
        if (!owner.cube.add(i.node)) this.problem(i.file, "same_cell");
      }
    }
    for (const s of this.spaceMap.values()) s.dir ||= path.join(this.root, this.nameOf(s.node));
    // 지난번에 다른 프로그램이 잡고 있어 못 바꾼 이름을 맞춘다
    for (const s of this.spaceMap.values()) this.rename(s);
    for (const i of this.itemMap.values()) this.rename(i);
    this.scanned = Date.now();
  }

  /** 켜져 있는 동안 밖에서 바뀐 것(고침·이름 바꿈·복사·지움·잠금 풀림)을 알아챈다. 명령마다 부르지만 scanMs에 한 번만 훑는다. */
  sync(): void {
    if (Date.now() - this.scanned < this.scanMs) return;
    this.scanned = Date.now();
    for (const e of [...this.spaceMap.values(), ...this.itemMap.values()]) {
      try { this.refresh(e); } catch { /* 이 요소는 다음에 다시 */ }
    }
    const top = this.list(this.root);
    const now = new Set([...top.files, ...top.dirs.flatMap((d) => [...(this.ownerOf(d)?.dir === d ? this.list(d).files : [d])])]);
    const known = new Set([...this.spaceMap.values(), ...this.itemMap.values()].map((e) => e.file));
    for (const i of this.issues) known.add(i.file);
    const changed = now.size !== known.size || [...now].some((f) => !known.has(f))
      || this.issues.some((i) => i.reason === "locked" || (i.reason !== "no_space" && i.reason !== "same_cell" && i.stamp !== stampAt(i.file)));
    if (changed) this.reload();
  }

  private list(dir: string): { files: string[]; dirs: string[] } {
    let all: fs.Dirent[] = [];
    try { all = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* 없음 */ }
    return {
      files: all.filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => path.join(dir, e.name)), // 심볼릭 링크는 따라가지 않는다
      dirs: all.filter((e) => e.isDirectory() && e.name !== HISTORY).map((e) => path.join(dir, e.name)),
    };
  }

  private problem(file: string, reason: WikiProblem["reason"]): void {
    this.issues.push({ file, reason, stamp: stampAt(file) });
  }

  /** 폴더 이름 끝의 (uuid 앞부분)으로 짝이 되는 아공간을 찾는다. 하나로 정해지지 않으면 없음. */
  private ownerOf(dir: string): SpaceEntry | undefined {
    const id = /\(([0-9a-f-]{8,36})\)$/.exec(path.basename(dir))?.[1];
    const hit = id ? [...this.spaceMap.values()].filter((s) => s.node.uuid.startsWith(id)) : [];
    return hit.length === 1 ? hit[0] : undefined;
  }

  private read(file: string): Entry | "broken" | "locked" {
    try {
      const st = fs.statSync(file);
      if (st.size > this.maxFile) return "broken";
      // UTF-8이 아니면 깨진 글자로 굳히지 않고 거절한다
      const node = parseNode(new TextDecoder("utf-8", { fatal: true }).decode(retryBusy(() => fs.readFileSync(file))));
      return node ? { node: this.clean(node), file, stamp: stampOf(st) } : "broken";
    } catch (e) {
      return isBusy(e) ? "locked" : "broken";
    }
  }

  /** 파일들을 읽는다. 같은 UUID가 여럿이면 우리가 지은 이름의 것 → 많이 고친 것을 고른다(탐색기의 '복사본'이 원본을 밀어내지 않게). */
  private load(files: string[], accept: (n: WikiNode) => boolean): Entry[] {
    const found: Entry[] = [];
    for (const f of files) {
      const e = this.read(f);
      if (typeof e === "string") this.problem(f, e);
      else if (!accept(e.node)) this.problem(f, "broken");
      else found.push(e);
    }
    const own = (e: Entry) => Number([e.node.uuid, e.node.uuid.slice(0, 8)].some((id) => e.file.endsWith(` (${id}).md`)));
    found.sort((a, b) => own(b) - own(a) || revs(b.node) - revs(a.node) || byText(a.file, b.file));
    const got = new Set<string>();
    return found.filter((e) => {
      if (this.entry(e.node.uuid) || got.has(e.node.uuid) || e.node.contents.some((c) => this.contentMap.has(c.uuid))) {
        this.problem(e.file, "duplicate_uuid");
        return false;
      }
      got.add(e.node.uuid);
      this.index(e.node);
      return true;
    });
  }

  /** 디스크 입구: 손으로 고친 파일의 숨은 문자도 요청과 같게 감독한다. */
  private clean<T extends WikiNode>(n: T): T {
    const g = (s: string, field: string, account: string, keepLineBreaks = false) => this.guard(s, { source: "disk", where: "wiki", field, account, keepLineBreaks });
    const label = <L extends { name?: string; note?: string }>(o: L): L => ({
      ...o, ...(o.name !== undefined ? { name: g(o.name, "axis", n.uuid) } : {}), ...(o.note !== undefined ? { note: g(o.note, "axis", n.uuid) } : {}),
    });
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

  // ───── 읽기 ─────
  problems(): WikiProblem[] {
    const now = [...this.bad].flatMap((u) => { const e = this.entry(u); return e ? [{ file: e.file, reason: "broken" as const }] : []; });
    return [...this.issues, ...now].map(({ file, reason }) => ({ file: path.relative(this.root, file), reason }));
  }

  spaces(): WikiSpace[] {
    return [...this.spaceMap.values()].map((s) => s.node).sort((a, b) => byText(a.title, b.title) || byText(a.uuid, b.uuid));
  }

  space(uuid: string): WikiSpace | undefined {
    const n = this.node(uuid);
    return n?.kind === "space" ? n : undefined;
  }

  items(space: string): WikiItem[] {
    return [...this.itemMap.values()].filter((i) => i.space === space).map((i) => i.node).sort((a, b) => {
      for (let k = 0; k < Math.max(a.at.length, b.at.length); k++) if ((a.at[k] ?? 0) !== (b.at[k] ?? 0)) return (a.at[k] ?? 0) - (b.at[k] ?? 0);
      return byText(a.title, b.title) || byText(a.uuid, b.uuid);
    });
  }

  cube(space: string): Cube<WikiItem> { return this.mustSpace(space).cube; }

  /** 요소·아공간. 파일이 밖에서 바뀌었으면 다시 읽는다. */
  node(uuid: string): WikiNode | undefined {
    const e = this.entry(uuid);
    if (e && this.refresh(e) === "gone") this.reload(); // 이름을 바꿨거나 지웠다
    return this.entry(uuid)?.node;
  }

  spaceOf(item: string): string | undefined { return this.itemMap.get(item)?.space; }

  content(uuid: string): { node: WikiNode; content: WikiContent } | undefined {
    const owner = this.contentMap.get(uuid);
    const node = owner === undefined ? undefined : this.node(owner);
    const content = node?.contents.find((c) => c.uuid === uuid);
    return node && content ? { node, content } : undefined;
  }

  private entry(uuid: string): AnyEntry | undefined { return this.spaceMap.get(uuid) ?? this.itemMap.get(uuid); }

  /** 파일이 밖에서 바뀌었으면 메모리와 합친다. broken·locked면 메모리 것을 그대로 둔다. */
  private refresh(e: AnyEntry): "ok" | "broken" | "locked" | "gone" {
    const now = stampAt(e.file);
    if (now === "none") return "gone";
    if (now === e.stamp) return "ok";
    const next = this.read(e.file);
    if (next === "locked") return "locked";
    const good = next !== "broken" && next.node.uuid === e.node.uuid && next.node.kind === e.node.kind
      && next.node.contents.every((c) => (this.contentMap.get(c.uuid) ?? e.node.uuid) === e.node.uuid);
    const merged = good ? this.merge(e.node, (next as Entry).node) : null;
    if (!merged || !this.swap(e, merged)) {
      if (!this.bad.has(e.node.uuid)) this.keepGood(e.node);
      this.bad.add(e.node.uuid);
      return "broken";
    }
    this.bad.delete(e.node.uuid);
    e.stamp = (next as Entry).stamp;
    if (serializeNode(merged) !== serializeNode((next as Entry).node)) {
      try { e.stamp = this.write(e.file, merged); } catch { e.stamp = ""; /* 다음에 다시 합친다 */ }
    }
    this.rename(e);
    return "ok";
  }

  /**
   * 사람이 편집기로 저장한 파일(disk)과 메모리(mem)를 합친다. 편집기에 열어 둔 동안 AI가 쓴 글을 옛 화면이 덮을 수 있다:
   * 파일에 없는 글은 되살리고, 옛 모습 그대로인 글은 지금 것을 지키고, 사람이 정말 고친 글만 새 고침으로 받는다(덮인 글은 history에).
   */
  private merge(mem: WikiNode, disk: WikiNode): WikiNode {
    const onDisk = new Map(disk.contents.map((c) => [c.uuid, c]));
    const contents = mem.contents.map((m) => {
      const d = onDisk.get(m.uuid);
      if (!d) return m;
      onDisk.delete(m.uuid);
      if (d.rev > m.rev) return d;
      if (d.title === m.title && d.body === m.body) return d.rev === m.rev ? d : m;
      if (d.rev < m.rev && this.history(m.uuid).some((h) => h.rev === d.rev && h.title === d.title && h.body === d.body)) return m;
      this.keep(mem.uuid, m);
      const { confirmed, ...rest } = m;
      return { ...rest, rev: m.rev + 1, title: d.title, body: d.body, ...(confirmed && d.body === m.body ? { confirmed } : {}) };
    });
    contents.push(...onDisk.values());
    if (disk.rev < mem.rev) return { ...mem, contents };
    const touched = disk.rev === mem.rev && (disk.title !== mem.title || disk.summary !== mem.summary);
    const head = { ...disk, contents, rev: touched ? disk.rev + 1 : disk.rev };
    // 축은 줄일 수 없다
    return head.kind === "space" && mem.kind === "space" && head.axes.length < mem.axes.length ? { ...head, axes: mem.axes } : head;
  }

  /** 메모리의 요소를 새 것으로 바꾼다. 좌표가 다른 요소와 겹치면 false. */
  private swap(e: AnyEntry, node: WikiNode): boolean {
    if (node.kind === "item") {
      const old = e.node as WikiItem;
      const cube = this.spaceMap.get((e as ItemEntry).space)!.cube;
      if (!parseCoord(node.at, cube.dims)) return false;
      const inside = cube.get(old.at)?.uuid === node.uuid;
      if (inside ? !cube.move(node.uuid, node) : false) return false;
      // 겹쳐서 밖에 있던 요소는 자리가 비었을 때만 들어간다
      if (!inside && cube.add(node)) this.issues = this.issues.filter((i) => i.reason !== "same_cell" || i.file !== e.file);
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
    this.bad.delete(uuid);
    if (e.node.kind === "item") {
      const { space } = e as ItemEntry;
      this.spaceMap.get(space)?.cube.remove(uuid);
      this.itemMap.delete(uuid);
      this.countShort(space, uuid, -1);
    } else this.spaceMap.delete(uuid);
  }

  // ───── 옛 글 ─────
  private historyFile(node: string): string { return path.join(this.root, HISTORY, `${node}.jsonl`); }

  /** 글의 옛 모습(고치기 전 순서대로). */
  history(content: string): WikiContent[] {
    const owner = this.contentMap.get(content);
    return owner === undefined ? [] : this.oldLines(owner).flatMap((l) => {
      try {
        const c = JSON.parse(l) as WikiContent;
        if (c?.uuid !== content) return [];
        const n = checkNode({ kind: "item", uuid: owner, rev: 1, title: "", summary: "", at: [], contents: [c] });
        return n ? [...this.clean(n).contents] : [];
      } catch {
        return [];
      }
    });
  }

  private oldLines(owner: string): string[] {
    try { return fs.readFileSync(this.historyFile(owner), "utf8").split("\n").filter(Boolean); } catch { return []; }
  }

  private keep(owner: string, old: WikiContent): void {
    const f = this.historyFile(owner);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    retryBusy(() => fs.appendFileSync(f, `\n${JSON.stringify(old)}`)); // 앞에 줄바꿈: 쓰다 끊긴 줄에 붙지 않게
  }

  /** 밖에서 파일이 깨졌을 때 마지막으로 멀쩡했던 모습을 옆에 남긴다(사람이 되살릴 수 있게). */
  private keepGood(n: WikiNode): void {
    try {
      fs.mkdirSync(path.join(this.root, HISTORY), { recursive: true });
      fs.writeFileSync(path.join(this.root, HISTORY, `${n.uuid}.last-good.txt`), serializeNode(n));
    } catch { /* 메모리에는 남아 있다 */ }
  }

  /** 되살릴 길이 없어진 것들의 옛 글도 지운다(휴지통 비운 뒤). */
  dropHistory(nodes: Iterable<string>): void {
    for (const n of nodes) {
      if (this.entry(n)) continue;
      for (const f of [this.historyFile(n), path.join(this.root, HISTORY, `${n}.last-good.txt`)]) { try { fs.rmSync(f, { force: true }); } catch { /* 남아도 쓰이지 않는다 */ } }
    }
  }

  /** 지운 글 하나의 옛 모습만 지운다(휴지통 비운 뒤). */
  dropEntryHistory(node: string, content: string): void {
    if (this.contentMap.has(content)) return;
    const lines = this.oldLines(node);
    const left = lines.filter((l) => { try { return (JSON.parse(l) as { uuid?: unknown }).uuid !== content; } catch { return false; } });
    if (left.length === lines.length) return;
    try { writeFileAtomic(this.historyFile(node), left.map((l) => `\n${l}`).join("")); } catch { /* 다음에 */ }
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
    const text = serializeNode(n);
    if (Buffer.byteLength(text) > this.maxFile) throw new WikiError("wiki_item_full", { max: Math.floor(this.maxFile / 1024 / 1024) }); // 다시 못 읽을 크기
    fs.mkdirSync(path.dirname(file), { recursive: true });
    retryBusy(() => writeFileAtomic(file, text));
    return stampOf(fs.statSync(file));
  }

  /** 제목에 맞게 파일(아공간이면 폴더도) 이름을 바꾼다. 실패하면 옛 이름으로 둔다 — 다음 시작 때 다시. */
  private rename(e: AnyEntry): void {
    const name = this.nameOf(e.node);
    const move = (from: string, to: string): string => {
      if (from === to) return from;
      try {
        if (fs.existsSync(from)) {
          if (fs.existsSync(to)) return from;
          fs.renameSync(from, to);
        }
        return to;
      } catch {
        return from;
      }
    };
    const was = e.file;
    e.file = move(was, path.join(path.dirname(was), `${name}.md`));
    for (const i of this.issues) if (i.file === was) i.file = e.file;
    if (!("dir" in e)) return;
    const dir = move(e.dir, path.join(this.root, name));
    if (dir === e.dir) return;
    for (const i of this.itemMap.values()) if (i.space === e.node.uuid) i.file = path.join(dir, path.basename(i.file));
    for (const i of this.issues) if (path.dirname(i.file) === e.dir) i.file = path.join(dir, path.basename(i.file));
    e.dir = dir;
  }

  /** 고치기 전에 부른다: 밖에서 깨졌거나 잡혀 있는 파일은 덮어쓰지 않는다. */
  private writable(uuid: string): AnyEntry {
    const e = this.entry(uuid);
    const file = e ? path.relative(this.root, e.file) : "";
    const was = e ? this.refresh(e) : "ok";
    if (was === "broken") throw new WikiError("wiki_file_broken", { file });
    if (was === "locked") throw new WikiError("wiki_busy", { file });
    if (was === "gone") this.reload();
    const now = this.entry(uuid);
    if (!now) throw new WikiError("wiki_not_found", { id: uuid });
    return now;
  }

  private mustSpace(uuid: string): SpaceEntry {
    const s = this.spaceMap.get(uuid);
    if (!s) throw new WikiError("wiki_space_missing", { id: uuid });
    return s;
  }

  private replace<T extends WikiNode>(e: AnyEntry, node: T): T {
    e.stamp = this.write(e.file, node);
    this.swap(e, node);
    this.rename(e);
    return node;
  }

  private fresh(c: NewContent, by: Author, how?: string): WikiContent {
    const at = Date.now();
    return {
      uuid: randomUUID(), rev: 1, title: c.title, body: c.body, by: by.uuid, byName: by.name, at,
      ...(how !== undefined ? { confirmed: { how, by: by.uuid, byName: by.name, at } } : {}), ...(c.also?.length ? { also: c.also } : {}),
    };
  }

  private axis(a: NewAxis): WikiAxis {
    const label = (o: { name?: string; note?: string }) => ({ ...(o.name ? { name: o.name } : {}), ...(o.note ? { note: o.note } : {}) });
    return { id: randomUUID(), ...label(a), values: (a.values ?? []).map(label) };
  }

  private putSpace(node: WikiSpace): void {
    const name = this.nameOf(node);
    const file = path.join(this.root, `${name}.md`);
    const stamp = this.write(file, node);
    this.spaceMap.set(node.uuid, { node, file, stamp, dir: path.join(this.root, name), cube: new Cube<WikiItem>(node.axes.length) });
    this.index(node);
  }

  /** evenIfTaken: 휴지통에서 아공간째 되살릴 때 — 원래 겹쳐 있던 요소도 잃지 않고 겹친 채로 되돌린다. */
  private putItem(space: string, node: WikiItem, evenIfTaken = false): void {
    const s = this.mustSpace(space);
    const taken = s.cube.get(node.at);
    if (taken && !evenIfTaken) throw new WikiError("wiki_cell_taken", { title: taken.title, id: taken.uuid });
    const file = path.join(s.dir, `${this.nameOf(node, space)}.md`);
    const stamp = this.write(file, node);
    this.itemMap.set(node.uuid, { node, file, stamp, space });
    this.countShort(space, node.uuid, 1);
    if (!s.cube.add(node)) this.problem(file, "same_cell");
    this.index(node);
  }

  createSpace(x: { title: string; summary: string; axes: NewAxis[]; promise: NewContent; view?: readonly number[] }, by: Author): WikiSpace {
    if (!x.promise.title.trim() || !x.promise.body.trim()) throw new WikiError("wiki_promise_required");
    const node: WikiSpace = {
      kind: "space", uuid: randomUUID(), rev: 1, title: x.title, summary: x.summary, axes: x.axes.map((a) => this.axis(a)),
      ...(x.view ? { view: x.view } : {}), contents: [this.fresh(x.promise, by)],
    };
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

  /** 축 값들을 통째로 바꿔 적는다(새 값 등록과 그 되돌리기). values[축] = 그 축의 값 전부. */
  setValues(space: string, values: readonly (readonly WikiValue[])[]): WikiSpace {
    this.mustSpace(space);
    const e = this.writable(space) as SpaceEntry;
    return this.replace(e, { ...e.node, rev: e.node.rev + 1, axes: e.node.axes.map((a, i) => ({ ...a, values: [...(values[i] ?? a.values)] })) });
  }

  createItem(space: string, at: readonly number[], x: { title: string; summary: string }, content: NewContent, by: Author, how?: string): WikiItem {
    const s = this.mustSpace(space);
    const coord = parseCoord(at, s.node.axes.length);
    if (!coord) throw new WikiError("wiki_coord_invalid", { dims: s.node.axes.length });
    // 읽지 못한 파일이 바로 이 칸의 요소일 수 있다
    const locked = this.issues.find((i) => i.reason === "locked" && path.dirname(i.file) === s.dir);
    if (locked) throw new WikiError("wiki_busy", { file: path.relative(this.root, locked.file) });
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
    const newBody = x.body !== undefined && x.body !== old.body;
    const touched = newBody || (x.title !== undefined && x.title !== old.title);
    const confirmed = typeof x.confirmed === "string" ? { how: x.confirmed, by: by.uuid, byName: by.name, at: Date.now() }
      : x.confirmed === null || newBody ? undefined : was;
    const next: WikiContent = {
      ...rest, rev: old.rev + 1, title: x.title ?? old.title, body: x.body ?? old.body,
      ...(touched ? { by: by.uuid, byName: by.name, at: Date.now() } : {}), // 확인 표시만 바꾸면 쓴 사람은 그대로
      ...(confirmed ? { confirmed } : {}), ...(also?.length ? { also } : {}),
    };
    this.keep(owner, old);
    this.replace(e, { ...e.node, contents: e.node.contents.map((c) => (c.uuid === uuid ? next : c)) });
    return next;
  }

  /** 요소·아공간의 제목·설명·좌표·기본 보기. */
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
  /** 지우기 전에 지금 내용을 담는다. 읽을 수 없는 파일이 섞여 있으면 담을 수 없으므로 던진다. */
  pack(uuid: string): WikiBox | null {
    const owner = this.contentMap.get(uuid);
    if (owner !== undefined) {
      const { node } = this.writable(owner);
      const index = node.contents.findIndex((c) => c.uuid === uuid);
      if (index >= 0) return { level: "content", node: owner, index, content: node.contents[index] };
    }
    if (!this.entry(uuid)) return null;
    const { node } = this.writable(uuid);
    if (node.kind === "item") return { level: "item", space: this.spaceOf(uuid)!, node };
    const items = this.items(uuid).map((i) => this.writable(i.uuid).node as WikiItem);
    return { level: "space", node, items };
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
    retryBusy(() => fs.rmSync(e.file, { force: true }));
    this.issues = this.issues.filter((i) => i.file !== e.file);
    this.forget(uuid);
  }

  /** 휴지통에서 되돌린다. 이미 있으면 건너뛴다. 자리가 없으면 아무것도 바꾸지 않고 던진다. */
  unpack(x: unknown): void {
    const b = x as { level?: unknown; node?: unknown; index?: unknown; content?: unknown; space?: unknown; items?: unknown } | null;
    const bad = new WikiError("wiki_file_broken", { file: "" });
    if (b?.level === "content") {
      if (typeof b.node !== "string") throw bad;
      const probe = checkNode({ kind: "item", uuid: b.node, rev: 1, title: "", summary: "", at: [], contents: [b.content] });
      if (!probe) throw bad;
      const [c] = this.clean(probe).contents;
      if (this.contentMap.has(c.uuid)) return;
      if (!this.entry(b.node)) throw new WikiError("wiki_item_missing");
      const e = this.writable(b.node);
      const contents = [...e.node.contents];
      contents.splice(typeof b.index === "number" ? b.index : contents.length, 0, c);
      this.replace(e, { ...e.node, contents });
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
      for (const i of items) if (!this.entry(i.uuid)) this.putItem(node.uuid, this.clean(i), true);
      return;
    }
    throw bad;
  }
}

function stampOf(st: fs.Stats): string { return `${st.mtimeMs}:${st.size}`; }

/** 파일의 지금 모습표. 없으면 none, 알 수 없으면(잠깐 잠김) 바뀐 것으로 본다. */
function stampAt(file: string): string {
  try {
    return stampOf(fs.statSync(file));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "?";
  }
}
