// 새 UI 휴지통(사용자 DM 4단계): 지운 것을 보고 되살린다. 비우기·영구 삭제는 아직 기존 관리 앱에서.
import { getLang, tr } from "../renderer/lang.js";
import { localeOf } from "../i18n.js";
import { conflictConfirmMessage, displayName, emptyTrashConfirmMessage, emptyTrashTargets, formatBytes, opErrorMessage, restoreConfirmMessage, restoreResultMessage, trashFlags, trashKindLabel, trashSummary, trashTitle } from "../renderer/view.js";
import type { TrashItem } from "../types.js";
import { el } from "./dom.js";
import type { Screen, ScreenContext } from "./screens.js";
import { confirmDialog } from "./menu.js";

export function createTrashScreen(ctx: ScreenContext): Screen {
  const root = el("div", "screen trash");
  const head = el("h2", "trash-title");
  const summary = el("p", "trash-summary");
  const msg = el("p", "trash-msg");
  msg.setAttribute("role", "status");
  msg.hidden = true;
  const list = el("ul", "trash-list");
  const note = el("p", "trash-note");
  // 비우기(지우기 1단계): 진행 중인 항목은 Hub가 남긴다 — 옛 관리 앱과 같은 규칙·문구
  const empty = el("button", "btn danger trash-empty-btn");
  empty.type = "button";
  const top = el("div", "trash-top");
  top.append(summary, empty);
  root.append(head, top, msg, list, note);
  let drawn = "";
  let busy = false;
  let asked = false;

  const show = (text: string, kind: "ok" | "err") => { msg.textContent = text; msg.className = `trash-msg ${kind}`; msg.hidden = false; };

  async function restore(t: TrashItem, b: HTMLButtonElement): Promise<void> {
    const ask = (text: string) => confirmDialog({ title: tr("btn_restore"), lines: text.split("\n\n"), ok: tr("btn_restore"), cancel: tr("fr_cancel") });
    if (busy || !await ask(restoreConfirmMessage(t))) return;
    busy = true; b.disabled = true; msg.hidden = true;
    try {
      let r = await window.admin.restoreTrash(t.id, false);
      if (!r.ok && r.code === "name_conflict" && r.conflicts) {
        if (!await ask(conflictConfirmMessage(r.conflicts))) return;
        r = await window.admin.restoreTrash(t.id, true);
      }
      if (r.ok) show(restoreResultMessage(r.data, { leftoverOnly: t.dmLeftover !== undefined }), "ok");
      else show(opErrorMessage(r.code, r.error), "err");
    } finally {
      busy = false;
      // 되살리지 못했으면 목록이 그대로라 줄을 다시 그리지 않는다 — 여기서 푼다
      b.disabled = !t.restorable;
      await ctx.refresh();
    }
  }

  function draw(items: TrashItem[] | undefined): void {
    list.replaceChildren();
    if (!items) return;
    if (items.length === 0) { list.append(el("li", "trash-empty", tr("trash_is_empty"))); return; }
    for (const t of [...items].sort((a, b) => b.deletedAt - a.deletedAt)) { // 최근 삭제가 위
      const li = el("li", "trash-row");
      li.dataset.kind = t.kind;
      const text = el("div", "trash-text");
      text.append(el("span", "trash-kind", trashKindLabel(t.kind)), el("span", "trash-name", displayName(trashTitle(t)) || t.id));
      const meta = el("div", "trash-meta", `${new Date(t.deletedAt).toLocaleString(localeOf(getLang()))} · ${formatBytes(t.bytes)}`);
      for (const f of trashFlags(t)) meta.append(el("span", "trash-flag", f));
      if (t.deletedByName !== undefined) meta.append(el("span", "trash-flag ai", tr("fr_trash_by_ai", { name: displayName(t.deletedByName) }))); // item 12
      const b = el("button", "btn trash-restore", tr("btn_restore"));
      b.type = "button";
      b.disabled = !t.restorable;
      b.addEventListener("click", () => void restore(t, b));
      li.append(text, meta, b);
      list.append(li);
    }
  }

  empty.addEventListener("click", async () => {
    const items = ctx.hub().snapshot?.trash ?? [];
    const target = emptyTrashTargets(items);
    if (busy || target.count === 0) return;
    if (!await confirmDialog({ title: tr("fr_trash_empty"), lines: emptyTrashConfirmMessage(target.count, target.bytes).split("\n\n"), ok: tr("fr_trash_empty"), cancel: tr("fr_cancel"), danger: true })) return;
    busy = true; empty.disabled = true; msg.hidden = true;
    try {
      const r = await window.admin.emptyTrash();
      if (r.ok) show(tr("fr_trash_emptied", { n: r.data.removed }), "ok"); else show(opErrorMessage(r.code, r.error), "err");
    } finally {
      busy = false;
      await ctx.refresh();
    }
  });

  return { root, update: () => {
    const snap = ctx.hub().snapshot;
    head.textContent = tr("nav_trash");
    // 휴지통 화면이 막 열렸으면 목록이 빠진 스냅샷일 수 있다 — 바로 다시 받는다(그동안은 불러오는 중)
    if (snap?.trashOmitted) { if (!asked) { asked = true; void ctx.refresh(); } summary.textContent = tr("fr_chat_loading"); return; }
    asked = false;
    const items = snap?.trash;
    head.textContent = tr("nav_trash");
    summary.textContent = trashSummary(items);
    note.textContent = tr("fr_trash_note");
    empty.textContent = tr("fr_trash_empty");
    empty.disabled = busy || !items || emptyTrashTargets(items).count === 0;
    const sig = JSON.stringify([getLang(), items]);
    if (sig !== drawn) { drawn = sig; draw(items); }
  } };
}
