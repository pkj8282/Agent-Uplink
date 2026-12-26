// 사람이 사용자 DM을 어디까지 읽었나(사용자 DM 3단계, 결정 D4: 안 읽은 수는 사용자 DM에만).
// AI의 읽은 위치(ReadState)와 섞지 않는다 — 사람은 계정이 아니다.
import fs from "node:fs";
import path from "node:path";
import { backupCorrupt, writeFileAtomic } from "./fsutil.js";

export class HumanReadStore {
  private readonly file: string;
  private marks = new Map<string, number>(); // channelId → 마지막으로 본 번호
  /** 손상 원본을 백업하지 못했으면 그 실행 동안 쓰지 않는다(유일한 원본을 덮어쓰지 않게). */
  private saveBlocked = false;

  constructor(dir: string) {
    this.file = path.join(dir, "human-read.json");
    if (!fs.existsSync(this.file)) return;
    try {
      const obj = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, unknown>;
      for (const [id, seq] of Object.entries(obj)) if (Number.isSafeInteger(seq) && (seq as number) >= 0) this.marks.set(id, seq as number);
    } catch {
      if (!backupCorrupt(this.file)) this.saveBlocked = true; // 빈 상태로 시작 → 지금 끝부터 다시 센다
    }
  }

  get(channelId: string): number | undefined {
    return this.marks.get(channelId);
  }

  /** 앞으로만 옮긴다(늦게 온 옛 표시가 되돌리지 않게). 바뀌었으면 true. */
  advance(channelId: string, seq: number): boolean {
    if ((this.marks.get(channelId) ?? -1) >= seq) return false;
    this.marks.set(channelId, seq);
    this.save();
    return true;
  }

  private save(): void {
    if (this.saveBlocked) return;
    try {
      writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(this.marks), null, 2));
    } catch {
      // 쓰기 실패해도 메모리에는 남는다
    }
  }
}
