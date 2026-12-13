// 요소 하나 = 파일 하나(사용자 설계). 사람이 메모장으로 열어도 읽히는 마크다운이고, 정보는 `<!-- uplink:… {json} -->` 줄에서만 읽는다.
import { isUuid } from "../ids.js";
import { parseCoord } from "./cube.js";
import type { WikiAxis, WikiConfirmed, WikiContent, WikiNode, WikiValue } from "../../shared/wiki.js";

const ITEM = "<!-- uplink:item ", CONTENT = "<!-- uplink:content ", END = " -->";

const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// '>'를 >로 적어 제목 속 "-->"가 주석을 끊지 않게 한다(JSON이라 읽을 때 저절로 돌아온다).
const mark = (open: string, o: object) => `${open}${JSON.stringify(o).replaceAll(">", "\\u003e")}${END}`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
// 본문 속 표시 줄 흉내는 앞에 \를 하나 붙여 저장하고 읽을 때 하나 뗀다.
const escapeBody = (s: string) => s.replace(/^(\\*<!-- uplink:)/gm, "\\$1");
const unescapeLine = (l: string) => (/^\\+<!-- uplink:/.test(l) ? l.slice(1) : l);

export function serializeNode(n: WikiNode): string {
  const { contents, ...head } = n;
  const out = [mark(ITEM, { v: 1, ...head }), `# ${oneLine(n.title)}`, ""];
  if (n.summary) out.push(oneLine(n.summary), "");
  for (const c of contents) {
    const { body, ...meta } = c;
    out.push(mark(CONTENT, meta), `## ${oneLine(c.title)}`, escapeBody(body), "");
  }
  return out.join("\n");
}

/** 파일 → 요소. 조금이라도 알 수 없으면 null(짐작해서 읽은 뒤 덮어쓰면 글을 잃는다). */
export function parseNode(text: string): WikiNode | null {
  const lines = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const json = (l: string, open: string): unknown => {
    const t = l.trimEnd();
    if (!t.endsWith(END)) return null;
    try { return JSON.parse(t.slice(open.length, -END.length)); } catch { return null; }
  };
  if (!lines[0].startsWith(ITEM)) return null;
  const head = json(lines[0], ITEM);
  if (!isObj(head) || head.v !== 1) return null;
  const contents: unknown[] = [];
  let i = 1;
  while (i < lines.length && !lines[i].startsWith("<!-- uplink:")) i++;
  // 사람이 눈에 보이는 제목·설명을 고치거나 덧붙였으면 그것을 따른다(안 읽고 지나치면 다음 쓰기 때 사라진다)
  const seen = lines.slice(1, i).map((l) => l.trim()).filter(Boolean);
  if (seen[0]?.startsWith("# ")) {
    const title = oneLine(seen.shift()!.slice(2));
    if (title && isStr(head.title) && title !== oneLine(head.title)) head.title = title;
  }
  const summary = oneLine(seen.join(" "));
  if (summary && isStr(head.summary) && summary !== oneLine(head.summary)) head.summary = summary;
  while (i < lines.length) {
    if (!lines[i].startsWith(CONTENT)) return null;
    const meta = json(lines[i], CONTENT);
    if (!isObj(meta)) return null;
    let j = i + 1;
    while (j < lines.length && !lines[j].startsWith("<!-- uplink:")) j++;
    const body = lines.slice(i + 1, j);
    if (body[0]?.startsWith("## ")) {
      const title = oneLine(body.shift()!.slice(3));
      if (title && isStr(meta.title) && title !== oneLine(meta.title)) meta.title = title;
    }
    if (body.at(-1) === "") body.pop(); // 글 사이의 빈 줄(쓸 때 하나 붙인 것)
    contents.push({ ...meta, body: body.map(unescapeLine).join("\n") });
    i = j;
  }
  const { v: _v, ...rest } = head;
  return checkNode({ ...rest, contents });
}

/** 모양 검사(파일·휴지통 공통). 알려진 칸만 골라 새로 만든다. */
export function checkNode(x: unknown): WikiNode | null {
  if (!isObj(x) || !isUuid(x.uuid) || !isCount(x.rev) || x.rev < 1 || !isStr(x.title) || !isStr(x.summary) || !Array.isArray(x.contents)) return null;
  const contents = x.contents.map(checkContent);
  if (!contents.every((c): c is WikiContent => c !== null) || new Set(contents.map((c) => c.uuid)).size !== contents.length) return null;
  const base = { uuid: x.uuid, rev: x.rev, title: x.title, summary: x.summary };
  if (x.kind === "item") {
    const at = parseCoord(x.at, Number.MAX_SAFE_INTEGER);
    return at ? { kind: "item", ...base, at, contents } : null;
  }
  if (x.kind === "space") {
    if (!Array.isArray(x.axes)) return null;
    const axes = x.axes.map(checkAxis);
    const view = Array.isArray(x.view) && x.view.every((v) => isCount(v) && v < axes.length) ? { view: x.view as number[] } : {}; // 이상하면 버려도 잃는 글이 없다
    return axes.every((a): a is WikiAxis => a !== null) ? { kind: "space", ...base, axes, ...view, contents } : null;
  }
  return null;
}

function checkContent(x: unknown): WikiContent | null {
  if (!isObj(x) || !isUuid(x.uuid) || !isCount(x.rev) || x.rev < 1 || !isStr(x.title) || !isStr(x.body) || !isStr(x.by) || !isStr(x.byName) || !isCount(x.at)) return null;
  let also: number[][] | undefined;
  if (x.also !== undefined) {
    if (!Array.isArray(x.also)) return null;
    const list = x.also.map((a) => parseCoord(a, Number.MAX_SAFE_INTEGER));
    if (!list.every((a) => a !== null)) return null;
    also = list.map((a) => [...a]);
  }
  const k = x.confirmed;
  let confirmed: WikiConfirmed | undefined;
  if (k !== undefined) {
    if (!isObj(k) || !isStr(k.how) || !isStr(k.by) || !isStr(k.byName) || !isCount(k.at)) return null;
    confirmed = { how: k.how, by: k.by, byName: k.byName, at: k.at };
  }
  return { uuid: x.uuid, rev: x.rev, title: x.title, body: x.body, by: x.by, byName: x.byName, at: x.at, ...(confirmed ? { confirmed } : {}), ...(also?.length ? { also } : {}) };
}

const optional = (o: Record<string, unknown>): { name?: string; note?: string } | null => {
  if ((o.name !== undefined && !isStr(o.name)) || (o.note !== undefined && !isStr(o.note))) return null;
  return { ...(o.name !== undefined ? { name: o.name as string } : {}), ...(o.note !== undefined ? { note: o.note as string } : {}) };
};

function checkAxis(x: unknown): WikiAxis | null {
  if (!isObj(x) || !isUuid(x.id) || !Array.isArray(x.values)) return null;
  const label = optional(x);
  const values = x.values.map((v) => (isObj(v) ? optional(v) : null));
  return label && values.every((v): v is WikiValue => v !== null) ? { id: x.id, ...label, values } : null;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** 제목 → 파일 이름에 쓸 부분. Windows가 막는 글자·이름을 바꾸고 40자에서 자른다(안에 적힌 제목은 그대로). */
export function fileTitle(title: string): string {
  const s = [...title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")].slice(0, 40).join("").replace(/^[\s.]+|[\s.]+$/g, "");
  if (!s) return "_";
  return RESERVED.test(s) ? `_${s}` : s;
}
