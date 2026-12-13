// Wiki(v3.3) 자료 모양과 한도 — Hub와 MCP가 같이 쓴다.
export const WIKI_TITLE_MAX = 120;
export const WIKI_SUMMARY_MAX = 300;
/** 확인 방법·축 뜻 같은 한 줄. */
export const WIKI_NOTE_MAX = 300;
export const WIKI_READ_IDS_MAX = 20;
/** wiki_read 한 번의 본문 합계(글자). */
export const WIKI_READ_CHARS = 60_000;
/** 아공간을 열 때 약속을 본문까지 보여 주는 한도(글자). 넘으면 제목만. */
export const WIKI_PROMISE_CHARS = 4_000;
export const WIKI_PAGE = 100;
export const WIKI_SEARCH_MAX = 10;
/** 글 하나에 달 수 있는 바로가기 수. */
export const WIKI_ALSO_MAX = 10;
/** 둘러보기 한 번에 보여 주는 바로가기 수. */
export const WIKI_LINKS_MAX = 50;

/** 축 값 하나. 순서가 곧 번호(0부터). 이름은 없어도 된다. */
export interface WikiValue { name?: string; note?: string }
/** 축 하나. id는 나중에 다른 아공간의 축과 이을 때 쓴다. 이름은 없어도 된다. */
export interface WikiAxis { id: string; name?: string; note?: string; values: WikiValue[] }

export interface WikiConfirmed { how: string; by: string; byName: string; at: number }
export interface WikiContent {
  uuid: string;
  /** 고칠 때마다 1씩 커진다 — 두 AI가 같은 글을 고치면 늦은 쪽이 거절된다. */
  rev: number;
  title: string;
  body: string;
  by: string;
  byName: string;
  at: number;
  confirmed?: WikiConfirmed;
  /** 바로가기를 둔 다른 칸들(끝의 0을 뗀 좌표). 글은 여기 한 곳에만 있다. */
  also?: readonly (readonly number[])[];
}

interface WikiNodeBase { uuid: string; rev: number; title: string; summary: string; contents: readonly WikiContent[] }
/** 아공간. contents = 이 아공간을 어떻게 쓸지의 약속. */
export interface WikiSpace extends WikiNodeBase { kind: "space"; axes: readonly WikiAxis[]; /** 사람이 볼 때 처음 보여 줄 [세로축, 가로축]. */ view?: readonly number[] }
/** 요소. at = 끝의 0을 뗀 좌표. contents = 글들. */
export interface WikiItem extends WikiNodeBase { kind: "item"; at: readonly number[] }
export type WikiNode = WikiSpace | WikiItem;

// ───── Hub 응답(Response.wiki) — MCP가 글로 바꾼다 ─────
/** 좌표 한 자리. 이름이 없으면 번호만. */
export interface WikiPlace { axis: number; name?: string; value: number; label?: string }
/** links = 다른 칸에 있는 글을 가리키는 바로가기(글 수에는 넣지 않는다). */
export interface WikiCount { items: number; contents: number; confirmed: number; links?: number }
/** 글이 있는 곳. space = 아공간 자신의 글(약속). */
export interface WikiHome { uuid: string; title: string; place: WikiPlace[]; space?: true }
export interface WikiLink { uuid: string; title: string; confirmed: boolean; place: WikiPlace[]; in: WikiHome }
export interface WikiContentInfo { uuid: string; rev: number; title: string; confirmed: boolean; body?: string }
export interface WikiNear { axis: number; name?: string; items: { uuid: string; title: string; value: number; label?: string }[]; more: number; empty: { value: number; label?: string }[]; emptyMore: number }
export interface WikiPart {
  uuid: string; rev: number; title: string; body: string; byName: string; at: number; confirmed?: { how: string; byName: string; at: number };
  in: WikiHome;
  also?: WikiPlace[][];
}
export type WikiReply =
  | { type: "spaces"; spaces: ({ uuid: string; title: string; summary: string; axes: WikiAxis[] } & WikiCount)[]; problems: number }
  | {
    type: "space"; uuid: string; rev: number; title: string; summary: string; axes: WikiAxis[]; view?: number[]; promise: WikiContentInfo[]; problems: number;
    links: WikiLink[]; linksMore: number;
    total: number; offset: number;
    items: ({ uuid: string; title: string; summary: string; place: WikiPlace[] } & Omit<WikiCount, "items">)[];
    groups?: ({ place: WikiPlace[] } & WikiCount)[];
  }
  | { type: "item"; uuid: string; rev: number; title: string; summary: string; place: WikiPlace[]; space: { uuid: string; title: string }; contents: WikiContentInfo[]; links: WikiLink[]; near: WikiNear[]; nearMore: number }
  | { type: "search"; words: number; total: number; hits: { uuid: string; title: string; confirmed: boolean; matched: number; snippet: string; in: WikiHome; space: string }[] }
  /** before = 옛 글이 더 있음: history로 이 rev보다 앞의 것을 이어서 읽는다. */
  | { type: "read"; parts: WikiPart[]; missing: string[]; rest: string[]; before?: number }
  | { type: "done"; what: "space" | "axes" | "content" | "item" | "edited" | "deleted"; uuid: string; rev?: number; title: string; place?: WikiPlace[]; item?: { uuid: string; title: string }; confirmed?: boolean; also?: WikiPlace[][] };
