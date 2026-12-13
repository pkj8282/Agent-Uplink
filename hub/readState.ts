// 읽은 위치(v3.2): <dataDir>/readstate/<계정>.json. 글은 채널 기록에 하나만 있고, 계정마다 "이 채널은 몇 번까지 읽었다"만 기억한다.
// 규칙: 볼 수 있는 채널에는 항상 위치가 있다 — 채널이 나타나거나 새로 볼 수 있게 된 순간에 적는다(Hub).
// 시각으로 짐작하지 않으므로 시계가 틀리거나 다른 PC의 시각이 달라도 글을 놓치지 않는다.
// 채널이 목록에서 빠져도 위치는 그대로 둔다 — 되살아나면 이어서 읽는다(따로 보류할 사본이 없다).
import fs from "node:fs";
import path from "node:path";
import { backupCorrupt, writeFileAtomic } from "./fsutil.js";
import { isSafeAccountId } from "./ids.js";

/** 숫자 = 그 번호까지 읽음. fromTs = 그 시각의 글부터 안 읽음(옛 받은편지함에서 옮긴 것 — 채널을 처음 볼 때 번호로 바꾼다). */
export type Mark = number | { fromTs: number };

export interface ReadRecord {
  v: 1;
  channels: Record<string, Mark>;
}

/** 번호 상한. 손으로 고친 파일의 엄청난 번호가 채널 번호 바닥(maxSeq)을 망가뜨리지 않게 한다. */
const SEQ_LIMIT = 2 ** 40;

const isCount = (n: unknown, limit: number): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) < limit;

function parseMark(x: unknown): Mark | null {
  if (isCount(x, SEQ_LIMIT)) return x;
  const ts = x && typeof x === "object" ? (x as { fromTs?: unknown }).fromTs : undefined;
  return isCount(ts, Number.MAX_SAFE_INTEGER) ? { fromTs: ts } : null;
}

/** 손으로 고칠 수 있는 파일이라 모양을 검사한다. 틀린 칸만 버리고, 뼈대가 틀리면 null. */
export function parseReadRecord(x: unknown): ReadRecord | null {
  if (!x || typeof x !== "object") return null;
  const { v, channels } = x as { v?: unknown; channels?: unknown };
  if (v !== 1 || !channels || typeof channels !== "object" || Array.isArray(channels)) return null;
  return {
    v: 1,
    channels: Object.fromEntries(Object.entries(channels).map(([k, m]) => [k, parseMark(m)] as const).filter((e): e is readonly [string, Mark] => e[1] !== null)),
  };
}

/** 메모리에서는 Map으로 — 채널 id가 물려받은 속성 이름과 겹쳐도 안전하게. */
type Marks = Map<string, Mark>;

export class ReadState {
  private readonly dir: string;
  private states = new Map<string, Marks>();
  /** 원본을 읽거나 보존하지 못한 계정 — 이번 실행 동안 파일을 덮어쓰지 않는다(다른 색인과 같은 관례). */
  private blocked = new Set<string>();
  /** 폴더 자체를 읽지 못함(잠김 등) — 정상 파일이 있을 수 있으니 이번 실행 동안 아무것도 덮어쓰지 않는다. */
  private allBlocked = false;

  constructor(opts: { dir: string; onCorrupt?: (uuid: string) => void }) {
    this.dir = path.join(opts.dir, "readstate");
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.dir);
    } catch (e) {
      this.allBlocked = (e as NodeJS.ErrnoException).code !== "ENOENT";
      if (this.allBlocked) opts.onCorrupt?.("*");
    }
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
      if (rec) { this.states.set(uuid, new Map(Object.entries(rec.channels))); continue; }
      if (!backupCorrupt(file)) this.blocked.add(uuid);
      opts.onCorrupt?.(uuid);
    }
  }

  private file(uuid: string): string {
    return path.join(this.dir, `${uuid}.json`);
  }

  private save(uuid: string): void {
    const rec = this.record(uuid);
    if (!rec || this.allBlocked || this.blocked.has(uuid)) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      writeFileAtomic(this.file(uuid), JSON.stringify(rec));
    } catch {
      // 쓰기 실패해도 메모리 유지(다음 저장 때 다시)
    }
  }

  /** 그 계정의 위치 기록이 있는가(메모리 기준). */
  has(uuid: string): boolean {
    return this.states.has(uuid);
  }

  /** 이번 실행 동안 그 계정의 파일을 쓰지 않는다 — 다음 시작 때 처음부터 다시 옮길 수 있게. */
  block(uuid: string): void {
    this.blocked.add(uuid);
  }

  /** 여러 채널의 위치를 한 번에 적고 한 번 저장한다(기록이 없던 계정이면 만든다). */
  set(uuid: string, marks: Iterable<readonly [string, Mark]>): void {
    const had = this.states.get(uuid);
    const s: Marks = had ?? new Map();
    let changed = !had;
    for (const [c, m] of marks) { s.set(c, m); changed = true; }
    if (!changed) return;
    this.states.set(uuid, s);
    this.save(uuid);
  }

  mark(uuid: string, channelId: string): Mark | undefined {
    return this.states.get(uuid)?.get(channelId);
  }

  record(uuid: string): ReadRecord | null {
    const s = this.states.get(uuid);
    return s ? structuredClone({ v: 1 as const, channels: Object.fromEntries(s) }) : null;
  }

  /** 그 계정의 채널 기록을 지운다(서버에서 나감). */
  drop(uuid: string, channelIds: Iterable<string>): void {
    const s = this.states.get(uuid);
    if (!s) return;
    let changed = false;
    for (const c of channelIds) changed = s.delete(c) || changed;
    if (changed) this.save(uuid);
  }

  /** 되살릴 길이 없어진 채널의 기록을 모든 계정에서 지운다. */
  forget(channelIds: ReadonlySet<string>): void {
    for (const uuid of this.states.keys()) this.drop(uuid, channelIds);
  }

  /** 그 채널에서 누군가 읽은 가장 큰 번호(채널 번호가 그 밑으로 돌아가지 않게 하는 바닥). */
  maxSeq(channelId: string): number {
    let max = 0;
    for (const s of this.states.values()) {
      const m = s.get(channelId);
      if (typeof m === "number" && m > max) max = m;
    }
    return max;
  }

  remove(uuid: string): void {
    this.states.delete(uuid);
    if (this.allBlocked || this.blocked.has(uuid) || !isSafeAccountId(uuid)) return;
    try {
      fs.rmSync(this.file(uuid), { force: true });
    } catch {
      // 파일 삭제 실패해도 메모리에서는 제거됨
    }
  }
}
