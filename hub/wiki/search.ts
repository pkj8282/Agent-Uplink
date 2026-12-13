// Wiki 검색(v3.3): 띄어쓰기로 나눈 말이 들어 있는지 본다 — 조사가 붙은 한국어와 두 글자 말도 찾는다.
import { WIKI_SEARCH_MAX, type WikiContent, type WikiNode } from "../../shared/wiki.js";

const MAX_WORDS = 20;
const SNIPPET = 120;

/** 전각·자모·대소문자를 맞춘다. */
export const fold = (s: string): string => s.normalize("NFKC").toLowerCase();

// 글과 요소는 고칠 때마다 새 객체가 되므로, 맞춰 둔 글자를 객체에 매달아 다시 쓴다.
const cache = new WeakMap<object, { title: string; rest: string }>();
function folded(o: object, title: string, rest: string): { title: string; rest: string } {
  let f = cache.get(o);
  if (!f) { f = { title: fold(title), rest: fold(rest) }; cache.set(o, f); }
  return f;
}

export interface Hit { node: WikiNode; content: WikiContent; matched: number; snippet: string }

export function searchWiki(nodes: Iterable<WikiNode>, query: string): { words: number; total: number; hits: Hit[] } {
  const words = [...new Set(fold(query).split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
  const found: { node: WikiNode; content: WikiContent; matched: number; weight: number }[] = [];
  for (const node of words.length ? nodes : []) {
    const n = folded(node, node.title, node.summary);
    for (const content of node.contents) {
      const c = folded(content, content.title, content.body);
      let matched = 0, weight = 0;
      for (const w of words) {
        const k = c.title.includes(w) ? 9 : n.title.includes(w) || n.rest.includes(w) ? 3 : c.rest.includes(w) ? 1 : 0;
        if (k) { matched++; weight += k; }
      }
      if (matched) found.push({ node, content, matched, weight });
    }
  }
  found.sort((a, b) => b.matched - a.matched || b.weight - a.weight || Number(!!b.content.confirmed) - Number(!!a.content.confirmed) || b.content.at - a.content.at);
  return {
    words: words.length, total: found.length,
    hits: found.slice(0, WIKI_SEARCH_MAX).map(({ node, content, matched }) => ({ node, content, matched, snippet: snippet(content.body, words) })),
  };
}

/** 본문에서 맞은 곳 둘레 한 줄. 본문에 없으면 앞부분. */
export function snippet(body: string, words: readonly string[]): string {
  const text = body.normalize("NFKC").replace(/\s+/g, " ").trim();
  const low = text.toLowerCase();
  const at = words.map((w) => low.indexOf(w)).filter((i) => i >= 0);
  const chars = [...text];
  const hit = at.length ? [...text.slice(0, Math.min(...at))].length : 0;
  const from = Math.max(0, Math.min(hit - 40, chars.length - SNIPPET));
  return `${from > 0 ? "…" : ""}${chars.slice(from, from + SNIPPET).join("")}${from + SNIPPET < chars.length ? "…" : ""}`;
}
