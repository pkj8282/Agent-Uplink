// 채팅 5-1단계: 모든 Agent-Uplink 도구 결과 끝에 "안 읽은 긴급 글 N개" 한 줄(설계 11 규칙 6의 기본 단계 — 모든 AI에 통한다).
import type { Lang } from "../shared/i18n.js";
import { mcpMsg } from "./messages.js";

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };

export function urgentLine(count: number, lang: Lang): string | null {
  return count > 0 ? mcpMsg(lang, "urgent_unread", { count }) : null;
}

/**
 * 도구 처리기를 감싸 결과 끝에 긴급 알림을 붙인다. 수를 알아내지 못하면(로그인 전·Hub 오류·waitMs 넘김) 결과를 그대로 둔다 —
 * 알림 때문에 도구가 느려지거나 실패하면 안 된다.
 */
/** 지우기·되살리기 알림 줄(새 UI 지우기 1단계). Hub가 만든 글이라 한 줄로 정리해 붙인다. */
export function noticeLines(notices: string[], lang: Lang): string[] {
  return notices.map((t) => `${mcpMsg(lang, "notice_tag")} ${t.replace(/[\r\n]+/g, " ")}`);
}

type Status = number | { count: number; notices?: string[] };

export function withUrgent<A, R extends Result>(fn: (args: A, extra?: unknown) => Promise<R>, count: () => Promise<Status>, lang: () => Lang, waitMs = 1500): (args: A, extra?: unknown) => Promise<R> {
  return async (args: A, extra?: unknown) => {
    const r = await fn(args, extra);
    let st: Status = 0;
    try {
      st = await Promise.race([count(), new Promise<Status>((res) => { const t = setTimeout(() => res(0), waitMs); t.unref?.(); })]);
    } catch {
      return r;
    }
    const n = typeof st === "number" ? st : st.count;
    const notes = typeof st === "number" ? [] : noticeLines(st.notices ?? [], lang());
    const urgent = urgentLine(n, lang());
    const line = [...notes, ...(urgent ? [urgent] : [])].join("\n");
    if (!line) return r;
    const content = [...r.content];
    const last = content.length - 1;
    if (last >= 0 && content[last].type === "text") content[last] = { ...content[last], text: `${content[last].text}\n\n${line}` };
    else content.push({ type: "text", text: line });
    return { ...r, content };
  };
}
