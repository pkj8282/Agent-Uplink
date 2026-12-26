// 채팅 5-2단계: 깨우기 — Claude Code 소켓 전달(design 11 규칙 6의 1차).
// Claude Code는 자기가 띄운 프로세스(이 MCP 서버)에 받은편지함 소켓 주소와 열쇠를 환경 변수로 준다.
// 깨우기가 켜진 계정·서버의 안 읽은 긴급 글을 Hub에 묻고(urgent_pending), 이 세션의 소켓에만 한 번씩 써 넣는다.
// 일하는 세션에는 도구 사이에 들어가고, 쉬는 세션은 깨운다. Claude Code가 "다른 세션이 보낸 글"로 감싸 AI에게 준다(사용자 지시 아님).
// 공개 문서가 없는 기능이라 바뀌거나 막힐 수 있다 — 실패해도 도구 결과 끝 알림(5-1)은 그대로 간다.
import net from "node:net";
import path from "node:path";
import type { InboxItem } from "../shared/protocol.js";
import type { Lang } from "../shared/i18n.js";
import { mcpMsg } from "./messages.js";
import { oneLine } from "./text.js";

export interface SocketTarget { path: string; token: string }

const WIN_PIPE = /^\\\\\.\\pipe\\(LOCAL\\)?cc-msg-[0-9a-f]{32}$/;

/** 환경 변수에서 이 세션의 받은편지함. 형식이 다르면(다른 곳을 가리키면) 쓰지 않는다. UPLINK_WAKE=0이면 끈다. */
export function socketTarget(env: NodeJS.ProcessEnv): SocketTarget | null {
  if (env.UPLINK_WAKE === "0") return null;
  const p = env.CLAUDE_CODE_MESSAGING_SOCKET ?? "";
  const token = env.CLAUDE_CODE_MESSAGING_TOKEN ?? "";
  if (!token || token.length > 256 || /[\r\n]/.test(token)) return null;
  const ok = p.startsWith("\\\\") ? WIN_PIPE.test(p) : p.startsWith("/") && path.posix.isAbsolute(p) && p.length < 1024;
  return ok ? { path: p, token } : null;
}

const MAX_BODY = 4000;

export function wakeText(i: InboxItem, lang: Lang): string {
  const body = [...i.text].slice(0, MAX_BODY).join("").replace(/\r\n|\r|\n/g, "\n  ");
  const raised = i.ref?.kind === "raise" ? ` ${mcpMsg(lang, "ref_raise", { name: oneLine(i.ref.name ?? "?", 64) })}` : "";
  return mcpMsg(lang, "wake_text", { name: oneLine(i.fromName, 64), channel: oneLine(i.channelLabel, 128), raised, body: `  ${body}` });
}

/** 한 번 써 넣는다. 성공하면 true. 던지지 않는다. */
export function injectViaSocket(t: SocketTarget, text: string, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); resolve(ok); } };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    const sock = net.connect(t.path, () => {
      const lines = `${JSON.stringify({ type: "auth", token: t.token })}\n${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;
      sock.end(lines, () => { setTimeout(() => finish(true), 50).unref?.(); });
    });
    sock.on("error", () => finish(false));
  });
}

/** 긴급 글을 물어 소켓으로 한 번씩 알린다(같은 글은 이 프로세스에서 한 번만, 실패하면 다음 차례에 다시). */
export class WakeLoop {
  private sent = new Set<string>();
  private busy = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly o: { poll: () => Promise<InboxItem[]>; send: (text: string) => Promise<boolean>; lang: () => Lang }) {}

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const items = await this.o.poll();
      for (const i of items) {
        const key = `${i.channelId}:${i.seq}`;
        if (this.sent.has(key)) continue;
        if (await this.o.send(wakeText(i, this.o.lang()))) {
          this.sent.add(key);
          if (this.sent.size > 1000) this.sent.delete(this.sent.values().next().value as string);
        }
      }
    } catch {
      // Hub 꺼짐·계정 해제 등 — 다음 차례에
    } finally {
      this.busy = false;
    }
  }

  start(intervalMs = 3000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.(); // 이 타이머 때문에 MCP 프로세스가 끝나지 못하는 일이 없게
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
