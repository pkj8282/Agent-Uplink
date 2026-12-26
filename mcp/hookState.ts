// 채팅 5-3단계: 훅 플러그인용 세션 상태 파일. MCP가 자기 Claude Code 세션(CLAUDE_CODE_SESSION_ID)의 안 읽은 긴급 글 수를 적고,
// 플러그인 훅은 모든 도구 호출 뒤에 이 파일만 읽는다(Hub에 붙지 않아 빠르고, 관리 열쇠를 쓰지 않는다).
// 글 내용은 적지 않는다 — 수·언어·시각만. 폴더는 이 Windows 사용자의 임시 폴더 아래.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Lang } from "../shared/i18n.js";

const SID_RE = /^[A-Za-z0-9-]{8,128}$/;
/** 이만큼 지나도록 다시 쓰지 않으면 훅은 옛 정보로 본다(훅 쪽 기준 30초). */
const HEARTBEAT_MS = 10_000;

export function hookStateDir(): string {
  return path.join(os.tmpdir(), "agent-uplink", "hook");
}

export function hookStateFile(env: NodeJS.ProcessEnv, dir = hookStateDir()): string | null {
  if (env.UPLINK_HOOK_STATE === "0") return null;
  const sid = env.CLAUDE_CODE_SESSION_ID ?? "";
  return SID_RE.test(sid) ? path.join(dir, `${sid}.json`) : null;
}

export class HookStateWriter {
  private last: { count: number; at: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  constructor(private readonly o: { file: string; count: () => Promise<number>; lang: () => Lang; now?: () => number }) {}

  private now(): number { return this.o.now?.() ?? Date.now(); }

  private remove(): void {
    this.last = null;
    // 훅이 남기는 "이미 알림" 기록(<세션>.seen.json)도 같이 — 끝난 세션의 파일이 쌓이지 않게
    for (const f of [this.o.file, this.o.file.replace(/\.json$/, ".seen.json")]) {
      try { fs.rmSync(f, { force: true }); } catch { /* 다음에 */ }
    }
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      let count: number;
      try { count = await this.o.count(); } catch { this.remove(); return; }
      const now = this.now();
      if (this.last && this.last.count === count && now - this.last.at < HEARTBEAT_MS) return;
      fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
      const tmp = `${this.o.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, count, lang: this.o.lang(), updatedAt: now }));
      fs.renameSync(tmp, this.o.file);
      this.last = { count, at: now };
    } catch {
      // 쓰기 실패 — 훅은 파일이 오래되면 무시한다
    } finally {
      this.busy = false;
    }
  }

  start(intervalMs = 3000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.remove();
  }
}
