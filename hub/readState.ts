// 읽은 위치(v3.2): <dataDir>/readstate/<계정>.json. 글은 채널 기록에 하나만 있고, 계정마다 "이 채널은 몇 번까지 읽었다"만 기억한다.
// 채널이 목록에서 빠져도 위치는 그대로 둔다 — 되살아나면 이어서 읽는다(따로 보류·격리할 사본이 없다).
import fs from "node:fs";
import path from "node:path";
import { backupCorrupt, writeFileAtomic } from "./fsutil.js";
import { isSafeAccountId } from "./ids.js";

/** 숫자 = 그 번호까지 읽음. fromTs = 그 시각의 글부터 안 읽음(채널을 처음 볼 때 번호로 바꾼다). */
export type Mark = number | { fromTs: number };

export interface ReadRecord {
  v: 1;
  /** 위치 기록이 없는 채널은 이 시각 이후의 글을 안 읽은 것으로 본다. */
  start: number;
  /** 서버에 참가한 시각. */
  joined: Record<string, number>;
  channels: Record<string, Mark>;
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function parseMark(x: unknown): Mark | null {
  if (isCount(x)) return x;
  const ts = x && typeof x === "object" ? (x as { fromTs?: unknown }).fromTs : undefined;
  return isCount(ts) ? { fromTs: ts } : null;
}

const entriesOf = (x: unknown): [string, unknown][] => (x && typeof x === "object" && !Array.isArray(x) ? Object.entries(x) : []);

/** 손으로 고칠 수 있는 파일이라 모양을 검사한다. 틀린 칸만 버리고, 뼈대(v·start)가 틀리면 null. */
export function parseReadRecord(x: unknown): ReadRecord | null {
  if (!x || typeof x !== "object") return null;
  const r = x as { v?: unknown; start?: unknown; joined?: unknown; channels?: unknown };
  if (r.v !== 1 || !isCount(r.start)) return null;
  return {
    v: 1,
    start: r.start,
    joined: Object.fromEntries(entriesOf(r.joined).filter((e): e is [string, number] => isCount(e[1]))),
    channels: Object.fromEntries(entriesOf(r.channels).map(([k, v]) => [k, parseMark(v)] as const).filter((e): e is readonly [string, Mark] => e[1] !== null)),
  };
}

// 메모리에서는 Map으로 — 채널 id가 물려받은 속성 이름과 겹쳐도 안전하게.
interface State { start: number; joined: Map<string, number>; channels: Map<string, Mark> }

export class ReadState {
  private readonly dir: string;
  private states = new Map<string, State>();
  /** 원본을 읽거나 보존하지 못한 계정 — 이번 실행 동안 파일을 덮어쓰지 않는다(다른 색인과 같은 관례). */
  private blocked = new Set<string>();

  constructor(opts: { dir: string; onCorrupt?: (uuid: string) => void }) {
    this.dir = path.join(opts.dir, "readstate");
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir); } catch { /* 처음 */ }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const uuid = f.slice(0, -".json".length);
      if (!isSafeAccountId(uuid)) continue;
      const file = this.file(uuid);
      let raw: string;
      try {
        raw = fs.readFileSync(file, "utf8");
      } catch {
        this.blocked.add(uuid); // 잠깐 잠긴 정상 파일일 수 있다
        opts.onCorrupt?.(uuid);
        continue;
      }
      let rec: ReadRecord | null = null;
      try { rec = parseReadRecord(JSON.parse(raw)); } catch { /* 손상 */ }
      if (rec) { this.states.set(uuid, toState(rec)); continue; }
      if (!backupCorrupt(file)) this.blocked.add(uuid);
      opts.onCorrupt?.(uuid);
    }
  }

  private file(uuid: string): string {
    return path.join(this.dir, `${uuid}.json`);
  }

  private save(uuid: string): boolean {
    const s = this.states.get(uuid);
    if (!s || this.blocked.has(uuid)) return false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      writeFileAtomic(this.file(uuid), JSON.stringify(toRecord(s)));
      return true;
    } catch {
      return false; // 쓰기 실패해도 메모리 유지(다음 저장 때 다시)
    }
  }

  has(uuid: string): boolean {
    return this.states.has(uuid);
  }

  /** 새 계정: start 이후만 안 읽은 것으로, 지금 있는 채널은 지금 끝부터. */
  init(uuid: string, start: number, ends: Iterable<readonly [string, number]>): void {
    this.states.set(uuid, { start, joined: new Map(), channels: new Map(ends) });
    this.save(uuid);
  }

  /** 통째로 바꾼다. 파일에 적었으면 true. */
  put(uuid: string, r: ReadRecord): boolean {
    this.states.set(uuid, toState(r));
    return this.save(uuid);
  }

  record(uuid: string): ReadRecord | null {
    const s = this.states.get(uuid);
    return s ? structuredClone(toRecord(s)) : null;
  }

  mark(uuid: string, channelId: string): Mark | undefined {
    return this.states.get(uuid)?.channels.get(channelId);
  }

  /** 위치 기록이 없는 채널에 쓰는 기준 시각. */
  since(uuid: string, serverId: string | undefined): number {
    const s = this.states.get(uuid);
    if (!s) return Number.MAX_SAFE_INTEGER;
    return Math.max(s.start, (serverId !== undefined ? s.joined.get(serverId) : undefined) ?? 0);
  }

  /** 여러 채널의 위치를 한 번에 옮기고 한 번 저장한다. */
  advance(uuid: string, seqs: ReadonlyMap<string, number>): void {
    const s = this.states.get(uuid);
    if (!s || seqs.size === 0) return;
    for (const [c, n] of seqs) s.channels.set(c, n);
    this.save(uuid);
  }

  join(uuid: string, serverId: string, at: number, ends: Iterable<readonly [string, number]>): void {
    const s = this.states.get(uuid);
    if (!s) return;
    s.joined.set(serverId, at);
    for (const [c, n] of ends) s.channels.set(c, n);
    this.save(uuid);
  }

  leave(uuid: string, serverId: string, channelIds: Iterable<string>): void {
    const s = this.states.get(uuid);
    if (!s) return;
    s.joined.delete(serverId);
    for (const c of channelIds) s.channels.delete(c);
    this.save(uuid);
  }

  /** 그 채널에서 누군가 읽은 가장 큰 번호(채널 번호가 그 밑으로 돌아가지 않게 하는 바닥). */
  maxSeq(channelId: string): number {
    let max = 0;
    for (const s of this.states.values()) {
      const m = s.channels.get(channelId);
      if (typeof m === "number" && m > max) max = m;
    }
    return max;
  }

  /** 되살릴 길이 없어진 채널의 기록을 모든 계정에서 지운다. */
  forget(channelIds: ReadonlySet<string>): void {
    for (const [uuid, s] of this.states) {
      let changed = false;
      for (const c of channelIds) changed = s.channels.delete(c) || changed;
      if (changed) this.save(uuid);
    }
  }

  remove(uuid: string): void {
    this.states.delete(uuid);
    if (this.blocked.has(uuid) || !isSafeAccountId(uuid)) return;
    try {
      fs.rmSync(this.file(uuid), { force: true });
    } catch {
      // 파일 삭제 실패해도 메모리에서는 제거됨
    }
  }
}

function toState(r: ReadRecord): State {
  return { start: r.start, joined: new Map(Object.entries(r.joined)), channels: new Map(Object.entries(r.channels)) };
}

function toRecord(s: State): ReadRecord {
  return { v: 1, start: s.start, joined: Object.fromEntries(s.joined), channels: Object.fromEntries(s.channels) };
}
