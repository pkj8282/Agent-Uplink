// 새 UI 채팅 칸. 1단계 보기, 2단계 사람 글쓰기와 배지. 글은 남(AI·다른 PC)이 쓴 글자라 textContent로만 넣는다.
// 칸마다 따로 만든다: 두 칸에 다른 대화를 띄워도 섞이지 않는다. 보이는 동안만 새 글을 묻는다.
import { getLang, tr } from "../renderer/lang.js";
import { localeOf } from "../i18n.js";
import { confirmDialog } from "./menu.js";
import { el } from "./dom.js";
import { PAGE, applyRefs, canModify, channelOf, dayOf, isSendKey, mergeMessages, raisedSeqs, remoteTag, startsGroup, urgentAllowed, writeBlock, type ChatMessage } from "./chat.js";
import { chatName } from "./lists.js";
import { displayName, isUserDm } from "../renderer/view.js";
import { runDelete } from "./deleteFlow.js";
import type { PaneState } from "./model.js";
import type { Screen, ScreenContext } from "./screens.js";

/** 보이는 대화의 새 글을 묻는 간격. */
const POLL_MS = 2000;
/** 바닥에서 이만큼 안이면 "맨 아래에 있다"로 본다. */
const BOTTOM_SLACK = 24;

export function createChatScreen(ctx: ScreenContext): Screen {
  const root = el("div", "screen chat");
  const log = el("div", "chat-log");
  log.setAttribute("role", "log");
  const more = el("button", "btn chat-more");
  more.type = "button";
  const status = el("p", "chat-status");
  status.setAttribute("role", "status");
  const rows = el("div", "chat-rows");
  log.append(more, status, rows);
  const below = el("button", "btn chat-below");
  below.type = "button";
  const compose = el("div", "chat-compose");
  const input = el("textarea", "chat-input");
  input.rows = 1;
  const send = el("button", "btn chat-send");
  send.type = "button";
  // 긴급 스위치(5-1): 켜고 보내면 긴급 글. 보낸 뒤에는 꺼진다(실수로 계속 긴급이 되지 않게).
  const urgentBtn = el("button", "btn chat-urgent");
  urgentBtn.type = "button";
  urgentBtn.setAttribute("aria-pressed", "false");
  let urgentOn = false;
  const setUrgent = (on: boolean) => {
    urgentOn = on;
    urgentBtn.setAttribute("aria-pressed", String(on));
    compose.classList.toggle("urgent", on);
    send.textContent = tr(on ? "fr_chat_urgent_send" : "fr_chat_send");
  };
  urgentBtn.addEventListener("click", () => { setUrgent(!urgentOn); input.focus(); });
  const foot = el("p", "chat-foot");
  foot.setAttribute("role", "status");
  compose.append(urgentBtn, input, send);
  // 사용자 DM 지우기(4단계, D7: 사람만). 지우면 휴지통으로 — 새 UI 휴지통에서 되살린다.
  const tools = el("div", "chat-tools");
  const delDm = el("button", "btn danger chat-dm-delete");
  delDm.type = "button";
  tools.append(delDm);
  let goneKey: string | null = null; // 지워진 대화(지우기 1단계 — 어느 길로 지웠든 같은 안내)
  root.append(tools, log, below, compose, foot);
  const drafts = new Map<string, string>(); // 대화마다 쓰던 글 — 다른 대화로 잘못 보내지 않게
  let sending = false;

  let key: string | null = null;
  let msgs: ChatMessage[] = [];
  let hasMore = false;
  let state: "idle" | "loading" | "error" = "idle";
  let error = "";
  let gen = 0; // 대화를 바꾸면 늘린다 — 늦게 온 옛 대화의 답은 버린다
  let polling = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lang = "";
  let editing: { seq: number; draft: string } | null = null; // 고치는 중인 사람 글(다시 그려도 쓰던 글이 남게)

  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight <= BOTTOM_SLACK;
  const visible = () => root.isConnected && !document.hidden && root.offsetParent !== null;
  const toBottom = () => { log.scrollTop = log.scrollHeight; below.hidden = true; };

  /** 지금 화면에 그려진 글 목록(그 배열 그대로). 새 글만 뒤에 붙일 수 있는지 볼 때 쓴다(최적화). */
  let rendered: ChatMessage[] | null = null;

  function formats() {
    const locale = localeOf(getLang());
    return { locale, time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }), day: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric", weekday: "short" }) };
  }

  /** 글 하나의 줄(날짜 줄 포함)을 out에 넣는다. 고치는 중인 글이면 편집 칸을 돌려준다. */
  function buildRows(m: ChatMessage, prev: ChatMessage | undefined, f: ReturnType<typeof formats>, raised: Set<number>, out: HTMLElement[]): HTMLTextAreaElement | null {
    const { locale, time, day } = f;
    let editor: HTMLTextAreaElement | null = null;
    {
      if (!prev || dayOf(prev.ts) !== dayOf(m.ts)) out.push(el("div", "chat-day", day.format(m.ts)));
      if (m.ref && m.ref.kind !== "raise") { out.push(noticeRow(m, time.format(m.ts))); return null; }
      const row = el("div", "msg");
      if (m.human && m.urgent) row.classList.add("urgent");
      if (m.urgentRequest) row.classList.add("urgent-request");
      row.dataset.seq = String(m.seq);
      if (!prev || prev.ref || startsGroup(prev, m)) {
        row.classList.add("first");
        const head = el("div", "msg-head");
        head.append(el("span", m.human ? "msg-name human" : "msg-name", m.fromName));
        if (m.human) {
          const remote = !!m.origin; // 다른 PC 사람 글: 늘 원격 표시와 함께(규칙 2)
          const badge = el("span", remote ? "msg-tag human remote-human" : "msg-tag human", tr(remote ? "fr_chat_badge_remote" : "fr_chat_badge"));
          badge.title = tr(remote ? "fr_chat_badge_remote_hint" : "fr_chat_badge_hint");
          head.append(badge);
        }
        if (m.human && m.urgent) head.append(el("span", "msg-tag urgent", tr("fr_chat_badge_urgent")));
        if (m.urgentRequest) {
          const b = el("span", "msg-tag request", tr("fr_chat_badge_request"));
          b.title = tr("fr_chat_badge_request_hint");
          head.append(b);
        }
        const tag = remoteTag(m);
        if (tag) head.append(el("span", "msg-tag remote", tag));
        const t = el("time", "msg-time", time.format(m.ts));
        t.dateTime = new Date(m.ts).toISOString();
        head.append(t);
        row.append(head);
      }
      if (m.ref?.kind === "raise") row.append(el("div", "msg-raised-from", tr("fr_chat_raised_line", { name: m.ref.name ?? "?" })));
      if (editing?.seq === m.seq) {
        editor = editBox(m);
        row.append(editor.parentElement!);
      } else {
        const text = el("div", "msg-text", m.text);
        if (m.editedAt) {
          const mark = el("span", "msg-edited", ` ${tr("fr_chat_edited")}`);
          mark.title = new Date(m.editedAt).toLocaleString(locale);
          text.append(mark);
        }
        row.append(text);
        if (canModify(m, key)) row.append(actions(m));
        if (m.urgentRequest && urgentAllowed(key)) row.append(raiseBar(m, raised.has(m.seq)));
      }
      row.title = new Date(m.ts).toLocaleString(locale);
      out.push(row);
    }
    return editor;
  }

  function render(): void {
    const f = formats();
    const out: HTMLElement[] = [];
    const focused = editing !== null && rows.contains(document.activeElement) && document.activeElement?.classList.contains("msg-editor");
    let editor: HTMLTextAreaElement | null = null;
    const raised = raisedSeqs(msgs);
    msgs.forEach((m, i) => { editor = buildRows(m, msgs[i - 1], f, raised, out) ?? editor; });
    rows.replaceChildren(...out);
    rendered = msgs;
    if (editor && focused) { const e: HTMLTextAreaElement = editor; e.focus(); e.selectionStart = e.selectionEnd = e.value.length; }
    paintStatus();
  }

  /**
   * 새 글이 뒤에만 붙었으면 그 줄만 덧붙인다(최적화: 1000글일 때 새 글마다 전부 다시 만들면 약 50ms).
   * 결과는 render()와 같다 — 앞 글을 바꾸는 알림(고침·지움·되살림·올림)이 섞이면 부르지 않는다.
   */
  function appendRows(prevList: ChatMessage[], fresh: ChatMessage[]): void {
    const f = formats();
    const raised = raisedSeqs(msgs);
    const out: HTMLElement[] = [];
    let prev = prevList.at(-1);
    for (const m of [...fresh].sort((a, b) => a.seq - b.seq)) { buildRows(m, prev, f, raised, out); prev = m; }
    rows.append(...out);
    rendered = msgs;
    paintStatus();
  }

  /** 고침·지움·되살림 알림: 한 줄로 작게. AI에게 간 알림이라는 것을 마우스를 올리면 알려 준다. */
  function noticeRow(m: ChatMessage, at: string): HTMLElement {
    const r = m.ref!;
    const key = r.kind === "edit" ? "fr_chat_ref_edit" : r.kind === "delete" ? "fr_chat_ref_delete" : "fr_chat_ref_restore";
    const row = el("div", "msg notice");
    row.dataset.seq = String(m.seq);
    row.append(el("span", undefined, tr(key, { name: m.fromName, quote: r.quote })), el("time", "msg-time", at));
    row.title = tr("fr_chat_ref_hint");
    return row;
  }

  /** AI의 긴급 요청 아래: "긴급으로 올리기" 버튼, 이미 올렸으면 "긴급으로 올림" 표시. */
  function raiseBar(m: ChatMessage, done: boolean): HTMLElement {
    const bar = el("div", "msg-raise");
    if (done) { bar.append(el("span", "msg-raised", `✓ ${tr("fr_chat_raised")}`)); return bar; }
    const b = el("button", "btn small raise", tr("fr_chat_raise"));
    b.type = "button";
    b.title = tr("fr_chat_raise_hint");
    b.addEventListener("click", async () => {
      const id = channelOf(key);
      if (!id) return;
      b.disabled = true;
      const r = await window.admin.raise(id, m.seq);
      b.disabled = false;
      if (!r.ok) { showFail(r.error); return; }
      await poll();
    });
    bar.append(b);
    return bar;
  }

  function actions(m: ChatMessage): HTMLElement {
    const box = el("div", "msg-actions");
    const edit = el("button", "btn small", tr("fr_chat_edit"));
    edit.type = "button";
    edit.addEventListener("click", () => {
      editing = { seq: m.seq, draft: m.text };
      render();
      rows.querySelector(".msg-edit")?.scrollIntoView({ block: "nearest" }); // 저장·취소 버튼까지 보이게
      rows.querySelector<HTMLTextAreaElement>(".msg-editor")?.focus({ preventScroll: true });
    });
    const del = el("button", "btn small danger", tr("fr_chat_delete"));
    del.type = "button";
    del.addEventListener("click", () => void remove(m));
    box.append(edit, del);
    return box;
  }

  function editBox(m: ChatMessage): HTMLTextAreaElement {
    const box = el("div", "msg-edit");
    const area = el("textarea", "msg-editor");
    area.value = editing!.draft;
    area.rows = Math.min(8, Math.max(2, area.value.split("\n").length));
    const save = el("button", "btn small", tr("fr_chat_edit_save"));
    save.type = "button";
    const cancel = el("button", "btn small", tr("fr_chat_edit_cancel"));
    cancel.type = "button";
    const hint = el("span", "msg-edit-hint", tr("fr_chat_edit_hint"));
    const bar = el("div", "msg-edit-bar");
    bar.append(save, cancel, hint);
    box.append(area, bar);
    area.addEventListener("input", () => { if (editing) editing.draft = area.value; });
    area.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); editing = null; render(); }
      else if (isSendKey(e)) { e.preventDefault(); void saveEdit(m); }
    });
    save.addEventListener("click", () => void saveEdit(m));
    cancel.addEventListener("click", () => { editing = null; render(); });
    return area;
  }

  function showFail(detail: string): void {
    foot.hidden = false; foot.className = "chat-foot err"; foot.textContent = tr("fr_chat_action_failed", { detail });
  }

  async function saveEdit(m: ChatMessage): Promise<void> {
    const id = channelOf(key);
    if (!id || !editing || editing.seq !== m.seq) return;
    const text = editing.draft;
    if (text.trim() === "" || text === m.text) { editing = null; render(); return; }
    const r = await window.admin.editMessage(id, m.seq, text);
    if (!r.ok) { showFail(r.error); return; }
    editing = null;
    await poll();
  }

  async function remove(m: ChatMessage): Promise<void> {
    const id = channelOf(key);
    if (!id || !await confirmDialog({ title: tr("fr_chat_delete"), lines: [tr("fr_chat_delete_confirm")], ok: tr("fr_chat_delete"), cancel: tr("fr_cancel"), danger: true })) return;
    const r = await window.admin.deleteMessage(id, m.seq);
    if (!r.ok) { showFail(r.error); return; }
    await poll();
  }

  function paintStatus(): void {
    if (key !== null && key === goneKey) {
      more.hidden = true; rows.replaceChildren(); below.hidden = true;
      status.className = "chat-status"; status.textContent = tr("fr_chat_gone"); status.hidden = false;
      return;
    }
    more.hidden = !key || !hasMore || state !== "idle";
    more.textContent = tr("fr_chat_more");
    below.textContent = tr("fr_chat_new_below");
    status.className = state === "error" ? "chat-status err" : "chat-status";
    status.textContent = !key ? tr("fr_chat_pick")
      : state === "loading" ? tr("fr_chat_loading")
      : state === "error" ? tr("fr_chat_failed", { detail: error })
      : msgs.length === 0 ? tr("fr_chat_empty") : "";
    status.hidden = status.textContent === "";
  }

  // 사용자 DM을 맨 아래까지 보고 있으면 사람이 읽은 것으로 적는다(3단계). 위로 올려 보는 중에는 적지 않는다.
  const marked = new Map<string, number>();
  async function markSeen(): Promise<void> {
    const id = channelOf(key);
    const last = msgs.at(-1)?.seq ?? 0;
    const dm = id ? ctx.hub().snapshot?.dms.find((d) => d.channelId === id) : undefined;
    if (!id || !dm || !isUserDm(dm) || !visible() || !atBottom() || last <= (marked.get(id) ?? 0)) return;
    marked.set(id, last);
    const r = await window.admin.markRead(id, last);
    if (r.ok) await ctx.refresh(); else marked.delete(id);
  }

  async function loadLatest(): Promise<void> {
    const my = ++gen;
    const id = channelOf(key);
    msgs = []; hasMore = false; below.hidden = true;
    if (!id) { state = "idle"; render(); return; }
    state = "loading"; render();
    const r = await window.admin.read({ channelId: id, limit: PAGE });
    if (my !== gen) return;
    if (!r.ok) { state = "error"; error = r.error; render(); return; }
    state = "idle"; msgs = r.data.messages; hasMore = r.data.more;
    render(); toBottom();
    void markSeen();
  }

  async function loadOlder(): Promise<void> {
    const id = channelOf(key);
    if (!id || msgs.length === 0 || state !== "idle") return;
    const my = gen;
    more.disabled = true;
    const r = await window.admin.read({ channelId: id, before: msgs[0].seq, limit: PAGE });
    more.disabled = false;
    if (my !== gen) return;
    if (!r.ok) { state = "error"; error = r.error; paintStatus(); return; }
    const from = log.scrollHeight - log.scrollTop; // 보던 글이 그 자리에 남게
    msgs = mergeMessages(r.data.messages, msgs); hasMore = r.data.more;
    render();
    log.scrollTop = log.scrollHeight - from;
  }

  async function poll(): Promise<void> {
    const id = channelOf(key);
    if (polling || !id || state !== "idle" || !visible()) return;
    polling = true;
    const my = gen;
    try {
      const last = msgs.at(-1)?.seq ?? 0;
      const r = await window.admin.read({ channelId: id, after: last, limit: 500 });
      if (my !== gen || !r.ok || r.data.messages.length === 0) return;
      const stay = atBottom();
      const before = msgs;
      // 새 글이 뒤에만 붙고 앞 글을 바꾸는 알림이 없으면 덧붙이기만(최적화 — 결과는 다시 그리기와 같다)
      const appendOnly = rendered === before && r.data.messages.every((x) => x.seq > last && !x.ref);
      // 고침·지움 알림은 보이는 원래 글에 반영하고, 되살린 글은 하나씩 다시 불러온다
      const applied = applyRefs(mergeMessages(msgs, r.data.messages), r.data.messages);
      msgs = applied.messages;
      for (const seq of applied.refetch) {
        const one = await window.admin.read({ channelId: id, before: seq + 1, limit: 1 });
        if (my !== gen) return;
        if (one.ok && one.data.messages[0]?.seq === seq) msgs = mergeMessages(msgs, one.data.messages);
      }
      if (editing && !msgs.some((x) => x.seq === editing!.seq)) editing = null; // 고치던 글이 다른 칸에서 지워졌다
      if (appendOnly && applied.refetch.length === 0) appendRows(before, r.data.messages); else render();
      if (stay) toBottom(); else below.hidden = false;
      void markSeen();
    } finally { polling = false; }
  }

  const grow = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    input.style.overflowY = input.scrollHeight > 200 ? "auto" : "hidden"; // 짧을 때 스크롤 화살표가 안 보이게
  };

  async function submit(): Promise<void> {
    const id = channelOf(key);
    const text = input.value;
    if (!id || sending || text.trim() === "") return;
    sending = true; send.disabled = true;
    const r = await window.admin.send(id, text, urgentOn && urgentAllowed(key));
    sending = false; send.disabled = false;
    if (!r.ok) { foot.hidden = false; foot.className = "chat-foot err"; foot.textContent = tr("fr_chat_send_failed", { detail: r.error }); return; }
    if (channelOf(key) === id) { input.value = ""; grow(); setUrgent(false); }
    drafts.delete(`l:${id}`);
    foot.hidden = true;
    await poll(); toBottom();
  }

  delDm.addEventListener("click", async () => {
    const id = channelOf(key);
    const s = ctx.hub().snapshot;
    const dm = id ? s?.dms.find((d) => d.channelId === id) : undefined;
    if (!id || !s || !dm || !isUserDm(dm)) return;
    const ai = displayName(s.accounts.find((a) => dm.members.includes(a.uuid))?.name ?? "");
    delDm.disabled = true;
    // 사이드바 지우기와 같은 확인 창(지우기 1단계)
    if (await runDelete({ kind: "dm", id, name: ai, channelIds: [id], userDm: true }, { snapshot: () => ctx.hub().snapshot, refresh: () => ctx.refresh() }, delDm)) drafts.delete(key ?? "");
    delDm.disabled = false;
  });

  input.addEventListener("input", () => { if (key) drafts.set(key, input.value); grow(); });
  input.addEventListener("keydown", (e) => { if (isSendKey(e)) { e.preventDefault(); void submit(); } });
  send.addEventListener("click", () => void submit());
  more.addEventListener("click", () => void loadOlder());
  below.addEventListener("click", toBottom);
  log.addEventListener("scroll", () => { if (atBottom()) { below.hidden = true; void markSeen(); } });
  below.hidden = true;

  return { root, update: (pane: PaneState) => {
    if (!timer) timer = setInterval(() => { if (!root.isConnected && timer) { clearInterval(timer); timer = null; return; } void poll(); }, POLL_MS);
    const h = ctx.hub();
    const block = pane.chat ? writeBlock(pane.chat, h.snapshot) : null;
    // 대화가 목록에서 사라졌으면(지움) 쓰지 못하게 — 되살리면 다시 불러온다. 다른 PC 대화는 연결 상태를 읽었을 때만 판단한다
    const gone = !!pane.chat && !!h.snapshot && (pane.chat.startsWith("l:") || (pane.chat.startsWith("m:") && !!h.conn)) && chatName(pane.chat, h.snapshot, h.conn) === null;
    compose.hidden = !pane.chat || block !== null || gone;
    const dmNow = pane.chat ? h.snapshot?.dms.find((d) => `l:${d.channelId}` === pane.chat) : undefined;
    tools.hidden = !dmNow || !isUserDm(dmNow);
    delDm.textContent = tr("fr_dm_delete");
    if (gone && pane.chat === key && goneKey !== key) { goneKey = key; gen++; msgs = []; } // 보고 있던 대화가 지워짐
    if (goneKey !== null && pane.chat === goneKey && !gone) { goneKey = null; key = null; } // 되살림 → 아래에서 다시 불러온다
    if (block || !foot.classList.contains("err")) { foot.className = "chat-foot"; foot.textContent = block ? tr(block) : ""; foot.hidden = !block; }
    input.placeholder = tr("fr_chat_placeholder", { name: chatName(pane.chat, h.snapshot, h.conn) ?? "" });
    send.textContent = tr(urgentOn ? "fr_chat_urgent_send" : "fr_chat_send");
    urgentBtn.textContent = tr("fr_chat_urgent");
    urgentBtn.title = tr("fr_chat_urgent_hint");
    urgentBtn.hidden = !urgentAllowed(pane.chat);
    if (urgentBtn.hidden && urgentOn) setUrgent(false);
    if (pane.chat !== key) {
      if (key) drafts.set(key, input.value);
      key = pane.chat;
      input.value = (key && drafts.get(key)) || ""; grow();
      setUrgent(false);
      foot.className = "chat-foot"; foot.hidden = !block;
      void loadLatest(); return;
    }
    if (lang !== getLang()) { lang = getLang(); render(); } else paintStatus();
    if (state === "error" && key !== goneKey) void loadLatest(); // Hub가 돌아오면 다시(지워진 대화는 되살릴 때까지 쉰다)
  } };
}
