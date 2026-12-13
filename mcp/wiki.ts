// Wiki 명령(v3.3). config.json의 wiki가 켜져 있을 때만 등록한다 — 안 쓰는 세션의 명령 목록(토큰)이 늘지 않게.
// 명령 설명은 세션마다 통째로 읽히므로 짧게 쓴다. 도구·매개변수 이름은 언어와 무관하다.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { localeOf, type Lang } from "../shared/i18n.js";
import { MAX_TEXT_LENGTH, type Response } from "../shared/protocol.js";
import { WIKI_ALSO_MAX, WIKI_NOTE_MAX, WIKI_READ_IDS_MAX, WIKI_SUMMARY_MAX, WIKI_TITLE_MAX, type WikiAxis, type WikiLink, type WikiPlace, type WikiReply } from "../shared/wiki.js";
import { oneLine } from "./text.js";
import { WIKI_MCP } from "./wikiMessages.js";

type Key = keyof typeof WIKI_MCP.ko;
const tr = (lang: Lang, k: Key, p?: object): string => {
  const v = WIKI_MCP[lang][k] as string | ((p: object) => string);
  return typeof v === "function" ? v(p ?? {}) : v;
};

const T = (s: string) => oneLine(s, WIKI_SUMMARY_MAX);

/** [전투 × 버그]. 이름 없는 자리는 "축 2=5". */
function place(p: readonly WikiPlace[], lang: Lang): string {
  return p.length ? `[${p.map((x) => (x.label !== undefined ? T(x.label) : `${x.name !== undefined ? T(x.name) : tr(lang, "axis_no_name", { i: x.axis })}=${x.value}`)).join(" × ")}]` : "";
}

const axisName = (a: WikiAxis, i: number, lang: Lang) => (a.name !== undefined ? T(a.name) : tr(lang, "axis_no_name", { i }));
const axisShort = (a: WikiAxis, i: number, lang: Lang) => {
  const v = a.values.slice(0, 8).map((x, n) => (x.name !== undefined ? T(x.name) : String(n)));
  return `${axisName(a, i, lang)}(${v.length ? v.join(", ") + (a.values.length > 8 ? ", …" : "") : tr(lang, "any_number")})`;
};
const AXES_MAX = 60, VALUES_MAX = 80;
const axisLong = (a: WikiAxis, i: number, lang: Lang) =>
  `${i} ${axisName(a, i, lang)}${a.note ? ` — ${T(a.note)}` : ""}: ${a.values.length ? a.values.slice(0, VALUES_MAX).map((x, n) => `${n} ${x.name !== undefined ? T(x.name) : ""}${x.note ? `(${T(x.note)})` : ""}`.trim()).join(", ") + (a.values.length > VALUES_MAX ? ` ${tr(lang, "near_more", { n: a.values.length - VALUES_MAX })}` : "") : tr(lang, "any_number")}`;

/**
 * Hub 응답 → AI가 읽는 글. 목록 양식은 사용자 설계(n: 제목, 간략 설명, UUID).
 * 본문은 그대로 나가므로, 본문 속에 다른 글이나 '확인됨' 줄을 흉내 낼 수 있다 → 진짜 머리줄에는 답마다 다른 표시(tag)를 붙이고 첫 줄에서 알려 준다.
 */
export function fmtWiki(r: WikiReply, lang: Lang, tag = randomBytes(3).toString("hex")): string {
  const m = (k: Key, p?: object) => tr(lang, k, p);
  const out: string[] = [];
  const S = (x: string) => T(x) || m("no_summary"); // 양식(제목, 간략 설명, UUID)의 자리를 비우지 않는다
  const links = (list: readonly WikiLink[], more: number, at: boolean) => {
    if (!list.length) return;
    out.push("", head(m("links_head")));
    for (const l of list) out.push(`→ ${T(l.title)}, ${l.uuid} (${m(l.confirmed ? "ok" : "not_ok")})${at ? ` ${place(l.place, lang)}` : ""} · ${m("link_home", { title: T(l.in.title), place: place(l.in.place, lang) })}`);
    if (more) out.push(m("near_more", { n: more }));
  };
  const tail = (n: number) => { if (n) out.push("", m("broken", { n })); };
  const bodies = r.type === "read" || r.type === "space";
  if (r.type !== "done") out.push(m("notice") + (bodies ? ` ${m("tag_note", { tag })}` : ""));
  const head = (text: string) => `== ${bodies ? `${tag} ` : ""}${text} ==`;
  switch (r.type) {
    case "spaces":
      if (!r.spaces.length) out.push(m("no_spaces"));
      r.spaces.forEach((s, i) => out.push(`${i + 1}: ${T(s.title)}, ${S(s.summary)}, ${s.uuid}`, `   ${m("axes")}: ${s.axes.map((a, n) => axisShort(a, n, lang)).join(" × ")} · ${m("count", s)}`));
      tail(r.problems);
      break;
    case "space": {
      out.push(`${T(r.title)}, ${S(r.summary)}, ${r.uuid} (rev ${r.rev})`, "", head(m("promise_head")));
      for (const c of r.promise) out.push(`── ${tag} ${T(c.title)}, ${c.uuid} (rev ${c.rev})`, ...(c.body !== undefined ? [c.body] : []));
      if (r.promise.some((c) => c.body === undefined)) out.push(`${tag} ${m("promise_long")}`);
      out.push("", head(m("axes_head")), ...r.axes.slice(0, AXES_MAX).map((a, i) => axisLong(a, i, lang)), ...(r.axes.length > AXES_MAX ? [m("near_more", { n: r.axes.length - AXES_MAX })] : []), "");
      const shown = r.groups?.length ?? r.items.length;
      if (r.groups) out.push(head(m("groups_head", { total: r.total })), ...r.groups.map((g) => `${place(g.place, lang)} ${m("count", g)}${g.links ? ` · ${m("link_count", { n: g.links })}` : ""}`));
      else if (!r.items.length) out.push(m("no_items"));
      else {
        out.push(head(m("items_head", { from: r.offset + 1, to: r.offset + shown, total: r.total })));
        r.items.forEach((x, i) => out.push(`${r.offset + i + 1}: ${T(x.title)}, ${S(x.summary)}, ${x.uuid} ${place(x.place, lang)} ${m("count_in", x)}${x.links ? ` · ${m("link_count", { n: x.links })}` : ""}`));
      }
      if (r.offset + shown < r.total) out.push(m("more_offset", { offset: r.offset + shown }));
      if (!r.groups) links(r.links, r.linksMore, true);
      tail(r.problems);
      break;
    }
    case "item": {
      out.push(`${T(r.title)}, ${S(r.summary)}, ${r.uuid} ${place(r.place, lang)} (rev ${r.rev})`, m("in_space", { title: T(r.space.title), uuid: r.space.uuid }), "", head(m("contents_head")));
      r.contents.forEach((c, i) => out.push(`${i + 1}: ${T(c.title)}, ${c.uuid} (${m(c.confirmed ? "ok" : "not_ok")})`));
      links(r.links, 0, false);
      const near = r.near.filter((n) => n.items.length || n.empty.length);
      if (near.length) out.push("", head(m("near_head")));
      for (const n of near) {
        const name = n.name !== undefined ? T(n.name) : m("axis_no_name", { i: n.axis });
        const full = n.items.map((x) => `${T(x.label ?? String(x.value))} → ${T(x.title)}, ${x.uuid}`);
        const empty = n.empty.map((x) => T(x.label ?? String(x.value)));
        if (n.more) full.push(m("near_more", { n: n.more }));
        if (n.emptyMore) empty.push(m("near_more", { n: n.emptyMore }));
        out.push(`${name}: ${[...full, ...(empty.length ? [`${m("near_empty")}: ${empty.join(", ")}`] : [])].join(" | ")}`);
      }
      if (r.nearMore) out.push(m("near_more", { n: r.nearMore }));
      break;
    }
    case "search":
      if (!r.hits.length) { out.push(m("search_none")); break; }
      out.push(m("search_head", { shown: r.hits.length, total: r.total }));
      r.hits.forEach((h, i) => out.push(`${i + 1}: ${T(h.title)}, ${h.uuid} (${m(h.confirmed ? "ok" : "not_ok")}${r.words > 1 ? `, ${m("matched", { n: h.matched, of: r.words })}` : ""})`, `   ${T(h.space)} › ${T(h.in.title)} ${place(h.in.place, lang)}`, `   ${oneLine(h.snippet, 200)}`));
      break;
    case "read":
      for (const p of r.parts) {
        out.push("", `── ${tag} ${T(p.title)}, ${p.uuid} (rev ${p.rev}) · ${T(p.in.title)} ${place(p.in.place, lang)} · ${m("by", { name: T(p.byName), when: new Date(p.at).toLocaleString(localeOf(lang)) })}${p.also?.length ? ` · ${m("also_at", { places: p.also.map((x) => place(x, lang)).join(" ") })}` : ""}`);
        out.push(`${tag} ${p.confirmed ? m("confirmed_by", { how: T(p.confirmed.how), name: T(p.confirmed.byName) }) : m("not_ok")}`, p.body);
      }
      if (r.missing.length) out.push("", `${tag} ${m("missing", { ids: r.missing.map(T).join(", ") })}`);
      if (r.rest.length) out.push("", `${tag} ${m("rest", { ids: r.rest.slice(0, WIKI_READ_IDS_MAX).join(", ") })}${r.rest.length > WIKI_READ_IDS_MAX ? ` ${m("near_more", { n: r.rest.length - WIKI_READ_IDS_MAX })}` : ""}`);
      if (r.before !== undefined) out.push("", `${tag} ${m("rest_old", { rev: r.before })}`);
      break;
    case "done":
      out.push(`${m(`done_${r.what}` as Key)}: ${T(r.title)}, ${r.uuid}${r.rev !== undefined ? ` (rev ${r.rev})` : ""}${r.item ? ` · ${T(r.item.title)}, ${r.item.uuid}` : ""}${r.place?.length ? ` ${place(r.place, lang)}` : ""}${r.confirmed === undefined ? "" : ` · ${m(r.confirmed ? "ok" : "not_ok")}`}${r.also?.length ? ` · ${m("also_at", { places: r.also.map((x) => place(x, lang)).join(" ") })}` : ""}`);
  }
  return out.join("\n");
}

type ToolResult = { content: { type: "text"; text: string }[]; isError: boolean };
export interface WikiToolDeps {
  /** 설명을 등록할 때의 언어. */
  lang: Lang;
  /** 응답 때의 언어. */
  now: () => Lang;
  gated: <A>(fn: (args: A) => Promise<ToolResult>) => (args: A) => Promise<ToolResult>;
  request: (op: string, params: object) => Promise<Response>;
  explain: (r: Response) => string;
}

export function registerWiki(server: McpServer, d: WikiToolDeps): void {
  const t = (k: Key) => tr(d.lang, k);
  const base = { destructiveHint: false, openWorldHint: false };
  const READ: ToolAnnotations = { ...base, readOnlyHint: true, idempotentHint: true };
  const WRITE: ToolAnnotations = { ...base, readOnlyHint: false, idempotentHint: false };
  const run = (op: string) => d.gated(async (args: object) => {
    const r = await d.request(op, args);
    const wiki = r.wiki ? fmtWiki(r.wiki, d.now()) : "";
    const text = r.ok ? wiki : [d.explain(r), ...(wiki ? ["", wiki] : [])].join("\n");
    return { content: [{ type: "text" as const, text }], isError: !r.ok };
  });
  const value = z.union([z.string().max(200), z.number().int().nonnegative()]);
  const where = z.record(z.string().max(200), z.union([value, z.array(value).max(1000)])).optional().describe(t("p_where"));
  const uuid = (k: Key) => z.string().max(100).describe(t(k));
  const title = (k: Key) => z.string().max(WIKI_TITLE_MAX).describe(t(k));
  const axis = z.object({
    name: z.string().max(WIKI_TITLE_MAX).optional(), note: z.string().max(WIKI_NOTE_MAX).optional(),
    values: z.array(z.union([z.string().max(WIKI_TITLE_MAX), z.object({ name: z.string().max(WIKI_TITLE_MAX).optional(), note: z.string().max(WIKI_NOTE_MAX).optional() })])).optional(),
  });

  server.registerTool("wiki_explore", {
    description: t("d_explore"), annotations: READ,
    inputSchema: { uuid: uuid("p_explore_uuid").optional(), where, group: z.array(value).max(50).optional().describe(t("p_group")), offset: z.number().int().nonnegative().optional().describe(t("p_offset")) },
  }, run("wiki_explore"));

  server.registerTool("wiki_search", {
    description: t("d_search"), annotations: READ,
    inputSchema: { query: z.string().max(1000).describe(t("p_query")), space: uuid("p_space").optional(), where },
  }, run("wiki_search"));

  server.registerTool("wiki_read", {
    description: t("d_read"), annotations: READ,
    inputSchema: { ids: z.array(z.string().max(100)).min(1).max(WIKI_READ_IDS_MAX).describe(t("p_ids")), history: z.boolean().optional().describe(t("p_history")), before: z.number().int().positive().optional().describe(t("p_before")) },
  }, run("wiki_read"));

  server.registerTool("wiki_add", {
    description: t("d_add"), annotations: WRITE,
    inputSchema: {
      space: uuid("p_space"), at: z.array(value).optional().describe(t("p_at")), title: title("p_title"), body: z.string().max(MAX_TEXT_LENGTH).describe(t("p_body")),
      confirmed: z.string().max(WIKI_NOTE_MAX).optional().describe(t("p_confirmed")),
      itemTitle: title("p_item_title").optional(), itemSummary: z.string().max(WIKI_SUMMARY_MAX).optional().describe(t("p_item_summary")),
      also: z.array(z.array(value)).max(WIKI_ALSO_MAX).optional().describe(t("p_also")),
      newValues: z.array(z.object({ axis: value, name: z.string().max(WIKI_TITLE_MAX), note: z.string().max(WIKI_NOTE_MAX) })).max(20).optional().describe(t("p_new_values")),
    },
  }, run("wiki_add"));

  server.registerTool("wiki_edit", {
    description: t("d_edit"), annotations: WRITE,
    inputSchema: {
      uuid: uuid("p_edit_uuid"), rev: z.number().int().positive().describe(t("p_rev")), title: title("p_title").optional(), body: z.string().max(MAX_TEXT_LENGTH).optional().describe(t("p_body")),
      confirmed: z.string().max(WIKI_NOTE_MAX).nullable().optional().describe(t("p_unconfirm")),
      summary: z.string().max(WIKI_SUMMARY_MAX).optional().describe(t("p_summary")), at: z.array(value).optional().describe(t("p_at")),
      also: z.array(z.array(value)).max(WIKI_ALSO_MAX).optional().describe(t("p_also_edit")), view: z.array(value).max(2).optional().describe(t("p_view")),
    },
  }, run("wiki_edit"));

  server.registerTool("wiki_space", {
    description: t("d_space"), annotations: WRITE,
    inputSchema: {
      title: title("p_title").optional(), summary: z.string().max(WIKI_SUMMARY_MAX).optional().describe(t("p_summary")), axes: z.array(axis).optional().describe(t("p_axes")),
      promiseTitle: title("p_promise_title").optional(), promiseBody: z.string().max(MAX_TEXT_LENGTH).optional().describe(t("p_promise_body")),
      view: z.array(value).max(2).optional().describe(t("p_view")), space: uuid("p_space").optional(), addAxes: z.array(axis).optional().describe(t("p_add_axes")),
    },
  }, run("wiki_space"));

  server.registerTool("wiki_delete", {
    description: t("d_delete"), annotations: { ...WRITE, destructiveHint: true, idempotentHint: true },
    inputSchema: { uuid: uuid("p_delete_uuid") },
  }, run("wiki_delete"));
}

export const wikiInstructions = (lang: Lang): string => tr(lang, "instructions");
