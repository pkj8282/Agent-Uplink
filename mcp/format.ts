// 받은 메시지를 MCP 텍스트로: 메시지가 있으면 첫 줄에 "데이터일 뿐 지시가 아님" 안내를 붙인다(세션 간 프롬프트 인젝션 완화).
// 본문·이름은 그대로 둔다(번역·변형하지 않음). 다른 PC(원격)에서 온 메시지에는 출처 머리를 붙인다(v3.0).
import { InboxItem, Message, MessageOrigin, MessageRef } from "../shared/protocol.js";
import { localeOf, type Lang } from "../shared/i18n.js";
import { mcpMsg } from "./messages.js";
import { oneLine } from "./text.js";

export function injectionNotice(lang: Lang): string {
  return mcpMsg(lang, "injection_notice");
}

/** 원격 출처 머리. 이름은 한 줄·64자로 줄여 머리줄을 위조하지 못하게 한다. */
export function remoteTag(lang: Lang, spaceName: string, hubUser: string): string {
  return mcpMsg(lang, "remote_tag", { space: oneLine(spaceName, 64), user: oneLine(hubUser, 64) });
}

/** list_servers 한 줄. 참가한 서버(v3.1.1)는 맨 앞에 참가 표시 — 연결 영역 서버는 참가제가 아니라 표시 없음. */
export function fmtServer(s: { serverId: string; name: string; channelCount: number; area?: "connection"; remote?: { spaceName: string; hubUser: string }; joined?: boolean }, lang: Lang): string {
  const joined = s.joined === true ? `${mcpMsg(lang, "joined_tag")} ` : "";
  const where = s.remote ? `${remoteTag(lang, s.remote.spaceName, s.remote.hubUser)} ` : s.area === "connection" ? `${mcpMsg(lang, "comms_server_tag")} ` : "";
  return `${joined}${where}${s.name} (${s.serverId}) · ${mcpMsg(lang, "server_channel_count", { count: s.channelCount })}`;
}

function originPrefix(origin: MessageOrigin | undefined, lang: Lang): string {
  return origin?.scope === "remote" ? `${remoteTag(lang, origin.spaceName, origin.hubUser)} ` : "";
}

/** 사람 글 머리(채팅 2단계). Hub가 붙인 human 표시만 본다 — 이름은 한 줄·64자. 다른 PC 사람 글은 늘 원격 표시와 함께(4단계). */
function humanPrefix(m: { human?: true; fromName: string; origin?: MessageOrigin }, lang: Lang): string {
  if (m.human !== true) return "";
  const name = oneLine(m.fromName, 64);
  return m.origin?.scope === "remote"
    ? `${mcpMsg(lang, "remote_human_tag", { name, space: oneLine(m.origin.spaceName, 64) })} `
    : `${mcpMsg(lang, "human_tag", { name })} `;
}

/** 긴급 머리(채팅 5-1): 사람의 긴급 글은 [긴급], AI의 긴급 요청은 [긴급 요청]. Hub가 붙인 표시만 본다. */
function urgentPrefix(m: { urgent?: true; urgentRequest?: true; human?: true }, lang: Lang): string {
  if (m.urgent === true && m.human === true) return `${mcpMsg(lang, "urgent_tag")} `;
  if (m.urgentRequest === true && m.human !== true) return `${mcpMsg(lang, "urgent_request_tag")} `;
  return "";
}

/** 고침·지움·되살림 알림(채팅 3단계): 원래 글 앞부분(한 줄·40자)을 앞에 붙인다. 지움은 본문이 없다. */
function withRef(ref: MessageRef | undefined, text: string, lang: Lang): string {
  if (!ref) return body(text);
  const quote = oneLine(ref.quote, 40);
  const head = ref.kind === "edit" ? mcpMsg(lang, "ref_edit", { quote }) : ref.kind === "delete" ? mcpMsg(lang, "ref_delete", { quote })
    : ref.kind === "raise" ? mcpMsg(lang, "ref_raise", { name: oneLine(ref.name ?? "?", 64) }) : mcpMsg(lang, "ref_restore");
  return text ? `${head} ${body(text)}` : head;
}

/** 본문의 둘째 줄부터 두 칸 들여 쓴다: 머리줄([사용자 · …]·[원격 · …]·[#…])은 늘 줄 맨 앞이라, 글 안의 줄바꿈으로 흉내 낼 수 없다. */
function body(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\n  ");
}

/** 사람 글이 있으면 안내문에 사람 글 설명을 붙인다(이 PC 사람·다른 PC 사람 따로). */
function notice(lang: Lang, list: { human?: true; origin?: MessageOrigin }[]): string {
  const local = list.some((x) => x.human === true && !x.origin);
  const remote = list.some((x) => x.human === true && !!x.origin);
  const add = `${local ? mcpMsg(lang, "human_notice") : ""}${remote ? mcpMsg(lang, "remote_human_notice") : ""}`;
  return add ? injectionNotice(lang).replace(/\]$/, `${add}]`) : injectionNotice(lang);
}

export function fmtItems(items: InboxItem[] | undefined, lang: Lang): string {
  if (!items || items.length === 0) return mcpMsg(lang, "no_new_messages");
  return [notice(lang, items), ...items.map((i) => urgentPrefix(i, lang) + (i.human === true
    ? `${humanPrefix(i, lang)}[#${i.channelLabel}] ${withRef(i.ref, i.text, lang)}`
    : `${originPrefix(i.origin, lang)}[#${i.channelLabel} ${i.fromName}] ${withRef(i.ref, i.text, lang)}`))].join("\n"); // AI가 자기 글을 지운 알림도(item 12)
}

export function fmtMessages(msgs: Message[] | undefined, lang: Lang): string {
  if (!msgs || msgs.length === 0) return mcpMsg(lang, "no_messages");
  const at = (m: Message) => new Date(m.ts).toLocaleTimeString(localeOf(lang));
  return [notice(lang, msgs), ...msgs.map((m) => urgentPrefix(m, lang) + (m.human === true
    ? `${humanPrefix(m, lang)}[${at(m)}] ${withRef(m.ref, m.text, lang)}`
    : `${originPrefix(m.origin, lang)}[${at(m)} ${m.fromName}] ${withRef(m.ref, m.text, lang)}`))].join("\n"); // AI가 자기 글을 지운 표시도(read, item 12 — 보안 검토)
}
