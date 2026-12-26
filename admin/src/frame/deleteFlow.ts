// 새 UI 지우기(1단계): 확인 창 → Hub 삭제(휴지통으로) → 새로 고침. 사이드바 메뉴·서버 버튼·사용자 DM 버튼이 함께 쓴다.
import { getLang, tr } from "../renderer/lang.js";
import { localeOf } from "../i18n.js";
import { deleteConfirmMessage, displayName, opErrorMessage } from "../renderer/view.js";
import type { IpcResult, Snapshot } from "../types.js";
import { deletePeople, type DeleteTarget } from "./lists.js";
import { confirmDialog } from "./menu.js";

/** 확인 창 문단(결정 E4·E6): 무엇이 함께 사라지는지 → 쓰는 AI(접속 중 수) → 마지막 글 → 되살릴 수 있음·AI 알림. 시험하려고 따로 둔다. */
export function deleteLines(t: DeleteTarget, s: Snapshot, lastTs: number): string[] {
  const main = t.userDm
    ? tr("fr_dm_delete_confirm", { name: displayName(t.name) })
    : deleteConfirmMessage(t.kind === "account" ? { kind: "account", name: t.name, uuid: t.id, dmCount: t.channelIds.length }
      : t.kind === "server" || t.kind === "comms-server" ? { kind: "server", name: t.name, channelCount: t.channelIds.length }
      : t.kind === "dm" ? { kind: "dm", names: t.name } : { kind: "channel", name: t.name, serverName: t.serverName ?? "" });
  const people = deletePeople(t, s);
  const online = people.filter((p) => p.online === true).length;
  const names = people.slice(0, 8).map((p) => p.name).join(", ") + (people.length > 8 ? tr("fr_del_more", { n: people.length - 8 }) : "");
  return [
    ...main.split("\n\n"),
    people.length ? tr(online ? "fr_del_people_online" : "fr_del_people", { names, count: people.length, online }) : tr("fr_del_people_none"),
    lastTs ? tr("fr_del_last", { when: new Date(lastTs).toLocaleString(localeOf(getLang())) }) : "",
    people.length ? tr("fr_del_notice") : "",
  ];
}

export async function runDelete(t: DeleteTarget, h: { snapshot: () => Snapshot | null; refresh: () => Promise<void> }, back: HTMLElement | null = null): Promise<boolean> {
  const s = h.snapshot();
  if (!s) return false;
  let last = 0;
  for (const id of t.channelIds.slice(0, 20)) {
    const r = await window.admin.read({ channelId: id, limit: 1 });
    if (r.ok) last = Math.max(last, r.data.messages.at(-1)?.ts ?? 0);
  }
  const ok = await confirmDialog({ title: tr("fr_del_title", { name: displayName(t.name) }), lines: deleteLines(t, s, last), ok: tr("btn_delete"), cancel: tr("fr_cancel"), danger: true });
  if (!ok) { back?.focus(); return false; }
  const r: IpcResult<void> = t.kind === "server" ? await window.admin.deleteServer(t.id)
    : t.kind === "channel" ? await window.admin.deleteChannel(t.id)
    : t.kind === "dm" ? await window.admin.deleteDm(t.id)
    : t.kind === "comms-server" ? await window.admin.connDeleteServer(t.id)
    : t.kind === "account" ? await window.admin.deleteAccount(t.id)
    : await window.admin.connDeleteChannel(t.id);
  await h.refresh();
  if (!r.ok) {
    await confirmDialog({ title: tr("fr_del_failed"), lines: [opErrorMessage(r.code, r.error)], ok: tr("btn_close") });
    back?.focus();
    return false;
  }
  return true;
}
