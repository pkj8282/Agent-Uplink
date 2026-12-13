import fs from "node:fs";
import path from "node:path";
import { Channel, Message, MessageOrigin } from "../shared/protocol.js";
import { Guard, plainGuard } from "./securityLog.js";
import { writeFileAtomic } from "./fsutil.js";

interface Entry {
  channel: Channel;
  ring: Message[];
  /** 로그 파일에 메모리(ring)보다 옛 글이 있을 수 있는가. */
  older: boolean;
  seq: number;
  file: string;
}

export class ChannelStore {
  private readonly dir: string;
  private readonly ringSize: number;
  private entries = new Map<string, Entry>();

  private readonly guard: Guard;

  constructor(opts: { dir: string; ringSize?: number; guard?: Guard }) {
    this.dir = opts.dir;
    this.guard = opts.guard ?? plainGuard;
    this.ringSize = opts.ringSize ?? 1000;
  }

  /** 채널 로그 파일 경로(등록 여부와 무관). */
  pathOf(kind: Channel["kind"], id: string): string {
    return path.join(this.dir, kind === "dm" ? "dm" : "servers", `${id}.jsonl`);
  }

  private pathFor(ch: Channel): string {
    return this.pathOf(ch.kind, ch.id);
  }

  /** 채널이 목록에 들어왔을 때(새로 만듦·복원·연결 복구). 처음 등록일 때만 부른다. */
  onRegister: ((ch: Channel) => void) | null = null;

  /** file: 로그 파일을 직접 정할 때(v3.0 통신 채널 — connection/ 아래). */
  register(ch: Channel, file?: string): void {
    const existing = this.entries.get(ch.id);
    if (existing) {
      existing.channel = ch; // 메타 갱신(멱등)
      return;
    }
    this.load(ch, file);
    this.onRegister?.(ch);
  }

  private load(ch: Channel, file?: string): void {
    file ??= this.pathFor(ch);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const entry: Entry = { channel: ch, ring: [], older: false, seq: 0, file };
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, "utf8");
      // 쓰다 꺼져 끝이 잘린 줄이면 줄을 바꿔 둔다 — 다음 글이 그 줄에 붙어 같이 깨지지 않게(글은 여기에만 있다)
      if (raw && !raw.endsWith("\n")) {
        try { fs.appendFileSync(file, "\n"); } catch { /* 쓰기 실패는 append와 같은 관례 */ }
      }
      const lines = raw.split("\n").filter(Boolean);
      entry.older = lines.length > this.ringSize;
      for (const line of lines.slice(-this.ringSize)) {
        const m = this.parseLine(line);
        if (!m) continue;
        entry.ring.push(m);
        if (m.seq > entry.seq) entry.seq = m.seq;
      }
      // 최근 줄이 전부 손상됐으면 번호를 옛 글에서 이어 간다(1로 돌아가지 않게)
      if (!entry.ring.length && entry.older) entry.seq = this.olderThanRing(entry).at(-1)?.seq ?? 0;
    }
    this.entries.set(ch.id, entry);
  }

  /** 로그 한 줄. 손상 줄은 null. */
  private parseLine(line: string): Message | null {
    try {
      const m = JSON.parse(line) as Message;
      if (!Number.isSafeInteger(m.seq) || typeof m.from !== "string" || typeof m.text !== "string") return null;
      // 디스크 입구(v2.1.2): 보낸 이름과 본문(줄바꿈·탭은 유지)
      const at = { source: "disk" as const, where: "log", account: String(m.from) };
      if (typeof m.fromName === "string") m.fromName = this.guard(m.fromName, { ...at, field: "fromName" });
      if (typeof m.text === "string") m.text = this.guard(m.text, { ...at, field: "text", keepLineBreaks: true });
      if (m.origin && typeof m.origin === "object") {
        m.origin = {
          scope: "remote",
          spaceName: this.guard(String(m.origin.spaceName ?? ""), { ...at, field: "spaceName" }),
          hubUser: this.guard(String(m.origin.hubUser ?? ""), { ...at, field: "hubUser" }),
        };
      }
      return m;
    } catch {
      return null;
    }
  }

  getChannel(id: string): Channel | undefined {
    return this.entries.get(id)?.channel;
  }

  append(channelId: string, from: string, fromName: string, text: string, origin?: MessageOrigin): Message {
    const e = this.entries.get(channelId);
    if (!e) throw new Error(`Channel not found: ${channelId}`);
    const msg: Message = { seq: ++e.seq, ts: Date.now(), channelId, from, fromName, text, ...(origin ? { origin } : {}) };
    e.ring.push(msg);
    this.trimRing(e);
    try {
      fs.appendFileSync(e.file, JSON.stringify(msg) + "\n");
    } catch {
      // 디스크 오류 시에도 인메모리 유지
    }
    return msg;
  }

  /**
   * 원격 거울(v3.0): 통신 서버가 정한 seq를 그대로 저장한다. 이미 가진 seq 이하면 버리고 null(재접속 중복 제거).
   */
  appendExternal(channelId: string, m: Omit<Message, "channelId">): Message | null {
    const e = this.entries.get(channelId);
    if (!e || !Number.isSafeInteger(m.seq) || m.seq <= e.seq) return null;
    const msg: Message = { ...m, channelId };
    e.seq = m.seq;
    e.ring.push(msg);
    this.trimRing(e);
    try {
      fs.appendFileSync(e.file, JSON.stringify(msg) + "\n");
    } catch {
      // 디스크 오류 시에도 인메모리 유지
    }
    return msg;
  }

  /**
   * 로컬 정리(v3.0): keep이 false인 메시지를 로그 파일과 메모리 링에서 지운다. 지운 개수를 돌려준다.
   * 동기 처리라 같은 스레드의 append와 섞이지 않는다. seq는 그대로 이어 간다(지운 뒤에도 다음 seq는 커진다).
   */
  prune(channelId: string, keep: (m: Message) => boolean): number {
    const e = this.entries.get(channelId);
    if (!e) return 0;
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(e.file, "utf8").split("\n").filter(Boolean);
    } catch {
      return 0;
    }
    const out: string[] = [];
    let removed = 0;
    for (const line of lines) {
      let m: Message | null = null;
      try {
        m = JSON.parse(line) as Message;
      } catch {
        // 손상 줄은 그대로 둔다(판단할 수 없으므로 지우지 않음)
      }
      if (m && typeof m.seq === "number" && !keep(m)) removed++;
      else out.push(line);
    }
    if (removed === 0) return 0;
    writeFileAtomic(e.file, out.length ? `${out.join("\n")}\n` : "");
    e.ring = e.ring.filter(keep);
    return removed;
  }

  /** 채널 로그 파일 위치(등록된 채널만). */
  fileOf(channelId: string): string | undefined {
    return this.entries.get(channelId)?.file;
  }

  /** 등록된 채널 전부. */
  all(): Channel[] {
    return [...this.entries.values()].map((e) => e.channel);
  }

  /** 등록된 채널 ID 목록. */
  ids(): string[] {
    return [...this.entries.keys()];
  }

  recent(channelId: string, limit: number): Message[] {
    const e = this.entries.get(channelId);
    if (!e) return [];
    return e.ring.slice(-limit);
  }

  /** 지금까지의 마지막 번호(없는 채널은 0). */
  lastSeq(channelId: string): number {
    return this.entries.get(channelId)?.seq ?? 0;
  }

  /** 번호 바닥을 올린다: 정리로 로그가 비면 다시 켤 때 번호가 1로 돌아가, 이미 읽은 위치보다 작은 새 글이 안 보이게 된다. */
  raiseSeq(channelId: string, floor: number): void {
    const e = this.entries.get(channelId);
    if (e && floor > e.seq) e.seq = floor;
  }

  /** after 다음 글부터 최대 max개(번호 오름차순, v3.2 읽은 위치). 메모리에 있는 최근 글보다 옛것은 로그 파일에서 읽는다. */
  since(channelId: string, after: number, max: number): Message[] {
    const e = this.entries.get(channelId);
    if (!e || after >= e.seq) return [];
    const out: Message[] = [];
    if (e.older && after + 1 < (e.ring[0]?.seq ?? Infinity)) {
      for (const m of this.olderThanRing(e)) {
        if (out.length >= max) return out;
        if (m.seq > after) out.push(m);
      }
    }
    for (const m of e.ring) {
      if (out.length >= max) break;
      if (m.seq > after) out.push(m);
    }
    return out;
  }

  /** ts 시각 이후 첫 글의 바로 앞 번호. 그런 글이 없으면 마지막 번호. */
  seqBefore(channelId: string, ts: number): number {
    const e = this.entries.get(channelId);
    if (!e) return 0;
    if (e.older && (e.ring[0]?.ts ?? Infinity) >= ts) {
      for (const m of this.olderThanRing(e)) if (m.ts >= ts) return m.seq - 1;
    }
    const first = e.ring.find((m) => m.ts >= ts);
    return first ? first.seq - 1 : e.seq;
  }

  private trimRing(e: Entry): void {
    if (e.ring.length <= this.ringSize) return;
    e.ring.shift();
    e.older = true;
  }

  /** 로그 파일에서 메모리의 첫 글보다 앞선 글들. */
  private olderThanRing(e: Entry): Message[] {
    let lines: string[];
    try {
      lines = fs.readFileSync(e.file, "utf8").split("\n");
    } catch {
      return [];
    }
    const out: Message[] = [];
    for (const line of lines) {
      if (!line) continue;
      const m = this.parseLine(line);
      if (m && m.seq < (e.ring[0]?.seq ?? Infinity)) out.push(m);
    }
    return out;
  }

  /** 채널 메타·인메모리 로그를 제거한다(라우팅 불가). 로그 파일은 휴지통 이동(trashOps)이 맡는다. */
  unregister(channelId: string): boolean {
    return this.entries.delete(channelId);
  }
}
