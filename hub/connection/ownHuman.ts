// 이 PC의 사람이 다른 PC와 이어진 대화에 보낸 글이 상대 서버를 거쳐 돌아왔는지 가린다.
// 돌아온 글의 보낸이·human 칸은 상대 서버가 마음대로 적을 수 있어 증거가 아니다. 이 Hub가 방금 실제로 보낸
// 채널·본문과 맞을 때만, 보낸 수만큼만 내 사람 글로 본다. 맞는 기록이 없으면 원격 출처를 붙인다(안전한 쪽).
import { createHash } from "node:crypto";

/** 보낸 뒤 이만큼 안에 돌아와야 내 글로 본다. */
export const ECHO_WAIT_MS = 60_000;
const MAX_WAITING = 200;

export class OwnHumanPosts {
  private waiting: { key: string; at: number }[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private keyOf(channelId: string, text: string): string {
    return createHash("sha256").update(JSON.stringify([channelId, text])).digest("hex");
  }

  /** 보내기 직전에 적는다. 돌려주는 함수는 상대가 거절했을 때 기록을 뺀다. */
  sent(channelId: string, text: string): () => void {
    const w = { key: this.keyOf(channelId, text), at: this.now() };
    this.waiting.push(w);
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    return () => { this.waiting = this.waiting.filter((x) => x !== w); };
  }

  /** 돌아온 글이 방금 보낸 것이면 true. 기록 하나는 한 번만 쓴다. */
  take(channelId: string, text: string): boolean {
    this.waiting = this.waiting.filter((x) => this.now() - x.at <= ECHO_WAIT_MS);
    const key = this.keyOf(channelId, text);
    const i = this.waiting.findIndex((x) => x.key === key);
    if (i < 0) return false;
    this.waiting.splice(i, 1);
    return true;
  }
}
