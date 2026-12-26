// Wiki 화면의 방문 기록(순수). 브라우저 뷰어의 주소(#w/…)와 뒤로 가기를 대신한다 — 칸마다 따로 가진다.
export type WikiRoute =
  | { page: "home" }
  | { page: "space"; uuid: string }
  | { page: "item"; uuid: string }
  | { page: "search"; query: string };
export interface WikiVisit { route: WikiRoute; scroll: number }
export interface WikiHistory { past: WikiVisit[]; now: WikiVisit }

const PAST_MAX = 100;

export function startHistory(): WikiHistory {
  return { past: [], now: { route: { page: "home" }, scroll: 0 } };
}

/** scroll = 떠나는 화면에서 보던 위치. 같은 곳이면 쌓지 않는다(다시 불러오기만). */
export function goRoute(h: WikiHistory, route: WikiRoute, scroll: number): WikiHistory {
  if (JSON.stringify(route) === JSON.stringify(h.now.route)) return { past: h.past, now: { route, scroll } };
  return { past: [...h.past, { route: h.now.route, scroll }].slice(-PAST_MAX), now: { route, scroll: 0 } };
}

export function backRoute(h: WikiHistory): WikiHistory {
  return h.past.length === 0 ? h : { past: h.past.slice(0, -1), now: h.past[h.past.length - 1] };
}
