// 사람이 대화를 지우거나 되살렸다는 알림(새 UI 지우기 1단계, 결정 E5). 그 대화를 쓰던 AI의 받은편지함에만, 다음 check 때 한 번.
// 대화 글이 아니라(지운 대화에는 더 쓸 수 없다) 계정마다 따로 쌓는다. check·wait 결과에는 넣지 않고(주인 결정 B: 기존 동작 그대로)
// MCP가 다음 도구 결과 끝에 붙인다(긴급 알림과 같은 자리). 깨우지 않는다.
import fs from "node:fs";
import path from "node:path";
import { backupCorrupt, writeFileAtomic } from "./fsutil.js";

export type NoticeWhat = "server" | "channel" | "dm" | "account";

/** 번역 문구가 아니라 자료만 적는다(언어는 보일 때 고른다 — 데이터 파일에 번역 문구를 남기지 않는 규칙). */
export interface Notice {
  ts: number; change: "deleted" | "restored"; what: NoticeWhat; name: string; count: number;
  channelId: string; kind: "server" | "dm";
  /** AI가 지웠으면 그 계정 이름(item 12). 없으면 사람이 한 일. */
  by?: string;
}

/** 계정마다 쌓아 두는 최대 수 — 넘치면 오래된 것부터 버린다(안 읽는 계정이 끝없이 쌓지 않게). */
export const NOTICE_MAX = 50;

export class NoticeStore {
  private readonly file: string;
  private byAccount = new Map<string, Notice[]>();
  private saveBlocked = false;

  constructor(dir: string) {
    this.file = path.join(dir, "notices.json");
    if (!fs.existsSync(this.file)) return;
    try {
      const obj = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, unknown>;
      for (const [uuid, list] of Object.entries(obj)) {
        if (!Array.isArray(list)) continue;
        const ok = list.filter((n): n is Notice => !!n && typeof n.ts === "number" && (n.change === "deleted" || n.change === "restored")
          && (n.what === "server" || n.what === "channel" || n.what === "dm" || n.what === "account") && typeof n.name === "string" && Number.isSafeInteger(n.count)
          && typeof n.channelId === "string" && (n.kind === "server" || n.kind === "dm") && (n.by === undefined || typeof n.by === "string"));
        if (ok.length) this.byAccount.set(uuid, ok.slice(-NOTICE_MAX));
      }
    } catch {
      if (!backupCorrupt(this.file)) this.saveBlocked = true; // 알림을 잃을 뿐 — 빈 상태로 시작
    }
  }

  add(uuids: Iterable<string>, n: Notice): void {
    let changed = false;
    for (const u of uuids) {
      const list = [...(this.byAccount.get(u) ?? []), n].slice(-NOTICE_MAX);
      this.byAccount.set(u, list);
      changed = true;
    }
    if (changed) this.save();
  }

  has(uuid: string): boolean {
    return (this.byAccount.get(uuid)?.length ?? 0) > 0;
  }

  /** 오래된 것부터 max개를 꺼낸다(꺼낸 것은 지운다). */
  take(uuid: string, max: number): Notice[] {
    const list = this.byAccount.get(uuid);
    if (!list || list.length === 0 || max <= 0) return [];
    const out = list.slice(0, max);
    const rest = list.slice(max);
    if (rest.length) this.byAccount.set(uuid, rest); else this.byAccount.delete(uuid);
    this.save();
    return out;
  }

  removeAccount(uuid: string): void {
    if (this.byAccount.delete(uuid)) this.save();
  }

  private save(): void {
    if (this.saveBlocked) return;
    try {
      writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(this.byAccount), null, 2));
    } catch {
      // 쓰기 실패해도 메모리에는 남는다
    }
  }
}
