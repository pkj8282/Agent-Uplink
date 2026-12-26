// 새 UI 채팅(DOM 없음 → Node에서 시험). 1단계는 보기만: 사람은 이 PC의 모든 대화를 보고, AI끼리 DM은 볼 수만 있다(design 11 규칙 3·4).
import type { AdminKey } from "../messages.js";
import { tr } from "../renderer/lang.js";
import { isUserDm } from "../renderer/view.js";
import type { Snapshot } from "../types.js";

/** shared/protocol.ts의 Message(관리 앱은 독립 빌드라 모양만 적는다). */
export interface ChatMessage {
  seq: number;
  ts: number;
  channelId: string;
  from: string;
  fromName: string;
  text: string;
  origin?: { scope: "remote"; spaceName: string; hubUser: string };
  /** 이 PC의 사람이 쓴 글(Hub가 붙인 표시). */
  human?: true;
  /** 고친 시각(3단계). */
  editedAt?: number;
  /** 사람 글을 고치거나 지우거나 되살렸다는 알림 글(3단계). */
  ref?: { kind: "edit" | "delete" | "restore" | "raise"; seq: number; quote: string; name?: string };
  /** 사람이 붙인 긴급 표시(5-1). */
  urgent?: true;
  /** AI가 사람에게 보낸 긴급 요청(5-1). */
  urgentRequest?: true;
}

/** 한 번에 불러오는 글 수. */
export const PAGE = 50;
/** 같은 사람의 글을 한 머리줄 아래 묶는 간격. */
const GROUP_GAP_MS = 5 * 60_000;

/** 사이드 바 키(lists.ts)에서 채널 id: "l:<id>", "m:dm:<id>", "m:<방식>:<id>". */
export function channelOf(key: string | null): string | null {
  if (!key) return null;
  if (key.startsWith("l:")) return key.slice(2) || null;
  if (key.startsWith("m:dm:")) return key.slice(5) || null;
  if (key.startsWith("m:")) {
    const i = key.indexOf(":", 2);
    return i > 0 && i + 1 < key.length ? key.slice(i + 1) : null;
  }
  return null;
}

export function mergeMessages(have: ChatMessage[], add: ChatMessage[]): ChatMessage[] {
  const by = new Map<number, ChatMessage>();
  for (const x of [...have, ...add]) by.set(x.seq, x);
  return [...by.values()].sort((a, b) => a.seq - b.seq);
}

export function dayOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const originKey = (x: ChatMessage) => (x.origin ? `${x.origin.spaceName}\n${x.origin.hubUser}` : "");

/** 이 글 위에 이름·시각 머리줄을 새로 붙이나. */
export function startsGroup(prev: ChatMessage | undefined, cur: ChatMessage): boolean {
  if (!prev) return true;
  // 긴급·긴급 요청 글은 머리줄에 배지가 있으니 늘 따로(사용자 DM 3단계: 같은 AI가 잇달아 쓴 긴급 요청이 묻히지 않게)
  if (prev.urgent || prev.urgentRequest || cur.urgent || cur.urgentRequest) return true;
  return prev.from !== cur.from || prev.human !== cur.human || originKey(prev) !== originKey(cur) || cur.ts - prev.ts > GROUP_GAP_MS || dayOf(prev.ts) !== dayOf(cur.ts);
}

/** 다른 PC에서 온 글의 표시. Hub가 붙인 출처라 본문으로 흉내 낼 수 없다. */
export function remoteTag(x: ChatMessage): string | null {
  return x.origin ? tr("fr_chat_remote", { space: x.origin.spaceName, user: x.origin.hubUser }) : null;
}

/** 사람이 이 대화에 쓸 수 없는 까닭(쓸 수 있으면 null). Hub도 같은 규칙으로 다시 막는다(humanCanWrite). */
export function writeBlock(key: string, s: Snapshot | null): AdminKey | null {
  if (!s) return "fr_chat_loading";
  const id = channelOf(key);
  const dm = s.dms.find((d) => d.channelId === id);
  if (dm) return isUserDm(dm) ? null : "fr_chat_ai_dm"; // 규칙 4: AI끼리 DM은 보기만, 사용자 DM은 쓴다(DM 2단계)
  if (key.startsWith("m:dm:")) return "fr_chat_ai_dm";
  return null;
}

/** 글쓰기 칸에서 Enter로 보낸다. Shift+Enter는 줄바꿈, 한글 조합 중 Enter는 글자를 확정할 뿐이다. */
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing;
}

/** 고치거나 지울 수 있는 글: 이 PC의 사람이 이 PC 안의 대화(l:)에 쓴 글(알림·다른 PC 글은 아님). Hub도 같은 규칙으로 다시 막는다. */
export function canModify(x: ChatMessage, key: string | null): boolean {
  return x.human === true && !x.ref && !x.origin && !!key?.startsWith("l:");
}

/**
 * 새로 받은 알림 글을 보이는 글에 반영한다: 고침은 원래 글의 글자와 수정 시각, 지움은 원래 글을 뺀다.
 * 되살림은 원래 글의 시각을 몰라 번호만 돌려주고(refetch), 화면이 그 글을 다시 불러온다.
 */
export function applyRefs(have: ChatMessage[], incoming: ChatMessage[]): { messages: ChatMessage[]; refetch: number[] } {
  let list = have;
  const refetch: number[] = [];
  for (const n of incoming) {
    if (!n.ref || n.human !== true || n.origin) continue; // 다른 PC의 알림은 그 PC의 번호라 여기 글에 맞출 수 없다
    const target = n.ref.seq;
    if (n.ref.kind === "edit") list = list.map((x) => (x.seq === target ? { ...x, text: n.text, editedAt: n.ts } : x));
    else if (n.ref.kind === "delete") list = list.filter((x) => x.seq !== target);
    else if (n.ref.kind === "restore") refetch.push(target);
    // raise(긴급 요청을 올림)는 원래 글을 바꾸지 않는다 — 올린 글 자체가 새 사람 글이다
  }
  return { messages: list, refetch };
}

/** 긴급 글을 보낼 수 있는 대화(5-1): 이 PC 안의 대화만. Hub도 같은 규칙(urgent_local_only). */
export function urgentAllowed(key: string | null): boolean {
  return !!key?.startsWith("l:");
}

/** 이미 긴급으로 올린 요청의 번호들(보이는 글 안의 올림 알림에서). */
export function raisedSeqs(list: ChatMessage[]): Set<number> {
  return new Set(list.filter((x) => x.human === true && x.ref?.kind === "raise" && !x.origin).map((x) => x.ref!.seq));
}
