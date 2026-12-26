// 새 UI "관리" 화면(지우기 2단계, 결정 E8·E9): 계정 / 제한·권한 / 보안 / 앱. 옛 관리 앱의 같은 기능을 옮긴다 — Hub와 이야기하는 부분·문구는 그대로 쓴다.
// 다른 사람·AI가 정한 글자는 textContent로만 넣는다.
import { getLang, tr } from "../renderer/lang.js";
import { localeOf } from "../i18n.js";
import {
  accountMeta, displayName, dmCountOf, findingCounts, findingSource, multiPeers, saveBlockedMessage, splitAccounts, syncResultMessage, unseenCount,
} from "../renderer/view.js";
import type { DeletePerms, SnapshotAccount } from "../types.js";
import { el } from "./dom.js";
import { confirmDialog, copyText, showMenu, toast } from "./menu.js";
import { runDelete } from "./deleteFlow.js";
import type { Screen, ScreenContext } from "./screens.js";
import { createCommsTab, createSpaceTab, createStorageTab } from "./connTabs.js";
import { createMeshTab } from "./meshTab.js";
import { createLockTab } from "./lockScreen.js";

export const MANAGE_TABS = ["accounts", "limits", "security", "lock", "app", "comms", "space1", "mesh", "storage"] as const;
/** 다중 연결 탭(규칙 1: 로컬과 섞지 않는다 — 구분선 뒤에 따로). */
const MULTI_TABS: readonly ManageTab[] = ["comms", "space1", "mesh", "storage"];
export type ManageTab = (typeof MANAGE_TABS)[number];
export const MANAGE_TAB_KEY = "agent-uplink.frame.manageTab";
export const SECURITY_SEEN_KEY = "agent-uplink.securitySeen"; // 옛 관리 앱 보안 화면과 같은 열쇠
/** 보안 기록을 봤다 — Hub 자료는 그대로라 틀이 스스로 다시 그리지 않으니 알린다(아래 줄의 수). */
export const SECURITY_SEEN_EVENT = "agent-uplink-security-seen";
const TAB_LABEL: Record<ManageTab, Parameters<typeof tr>[0]> = { accounts: "fr_mg_accounts", limits: "fr_mg_limits", security: "nav_security", lock: "fr_mg_lock", app: "fr_mg_app", comms: "sub_comms", space1: "sub_space1", mesh: "sub_mesh", storage: "sub_storage" };
const PERMS: (keyof DeletePerms)[] = ["server", "channel", "wikiItem", "wikiEntry", "message", "dm", "account"];
const PERM_LABEL: Record<keyof DeletePerms, Parameters<typeof tr>[0]> = { server: "fr_perm_server", channel: "fr_perm_channel", wikiItem: "fr_perm_wiki_item", wikiEntry: "fr_perm_wiki_entry",
  message: "fr_perm_message", dm: "fr_perm_dm", account: "fr_perm_account" };

const readTab = (): ManageTab => {
  try { const v = localStorage.getItem(MANAGE_TAB_KEY); return (MANAGE_TABS as readonly string[]).includes(v ?? "") ? (v as ManageTab) : "accounts"; } catch { return "accounts"; }
};

export function createManageScreen(ctx: ScreenContext): Screen {
  const root = el("div", "screen manage");
  const head = el("div", "mg-head");
  const title = el("h2", "mg-title");
  const viewer = el("button", "btn mg-viewer");
  viewer.type = "button";
  viewer.addEventListener("click", () => void window.admin.openViewer());
  head.append(title, viewer);
  const blocked = el("p", "mg-blocked");
  blocked.setAttribute("role", "alert");
  const tabs = el("div", "mg-tabs");
  tabs.setAttribute("role", "tablist");
  const body = el("div", "mg-body");
  root.append(head, blocked, tabs, body);
  let tab = readTab();
  let drawn = "";
  const cctx = { snapshot: () => ctx.hub().snapshot, conn: () => ctx.hub().conn, refresh: () => ctx.refresh() };
  const lockTab = createLockTab();
  const connTabs = { comms: createCommsTab(cctx), space1: createSpaceTab(cctx), mesh: createMeshTab(cctx), storage: createStorageTab(cctx) };

  // ───── 제한·권한(폼은 사용자가 고치는 중이면 새로 고침이 덮지 않는다) ─────
  const form = el("form", "mg-form");
  const field = (key: Parameters<typeof tr>[0]) => { const l = el("label", "mg-field"); const t = el("span"); const i = el("input"); i.type = "text"; i.inputMode = "numeric"; i.autocomplete = "off"; l.append(t, i); return { l, t, i, key }; };
  const fMax = field("cfg_max");
  const fBatch = field("cfg_batch");
  const wikiL = el("label", "mg-check");
  const wiki = el("input"); wiki.type = "checkbox";
  const wikiT = el("span");
  wikiL.append(wiki, wikiT);
  const wikiHint = el("p", "mg-hint");
  const perms = el("fieldset", "mg-perms");
  const permLegend = el("legend");
  const permHint = el("p", "mg-hint");
  const permBoxes = PERMS.map((k) => { const l = el("label", "mg-check"); const c = el("input"); c.type = "checkbox"; c.dataset.perm = k; const t = el("span"); l.append(c, t); return { k, l, c, t }; });
  perms.append(permLegend, permHint, ...permBoxes.map((b) => b.l));
  const save = el("button", "btn primary");
  save.type = "submit";
  const formMsg = el("p", "mg-msg");
  formMsg.setAttribute("role", "status");
  form.append(fMax.l, fBatch.l, wikiL, wikiHint, perms, save, formMsg);
  let dirty = false;
  form.addEventListener("input", () => { dirty = true; formMsg.className = "mg-msg"; formMsg.textContent = tr("form_dirty"); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = (s: string) => (/^\d+$/.test(s.trim()) && Number(s) >= 1 ? Number(s) : null);
    const max = n(fMax.i.value);
    const batch = n(fBatch.i.value);
    if (max === null || batch === null) { formMsg.className = "mg-msg err"; formMsg.textContent = tr(max === null ? "form_max_invalid" : "form_batch_invalid"); return; }
    const deletePerms = Object.fromEntries(permBoxes.filter((b) => !b.l.hidden).map((b) => [b.k, b.c.checked])) as unknown as DeletePerms;
    const cfg = ctx.hub().snapshot?.config;
    const r = await window.admin.setConfig({ maxChannelsPerServer: max, inboxMaxBatch: batch, ...(cfg?.wiki === undefined ? {} : { wiki: wiki.checked }), ...(cfg?.deletePerms ? { deletePerms } : {}) });
    if (!r.ok) { formMsg.className = "mg-msg err"; formMsg.textContent = r.code === "locked" ? tr("lk_locked_unsaved") : tr("save_failed", { detail: r.error }); return; }
    dirty = false;
    formMsg.className = "mg-msg ok"; formMsg.textContent = tr("form_saved");
    await ctx.refresh();
  });

  // ───── 앱(참가자 동기화) ─────
  const app = el("div", "mg-app");
  const syncH = el("h3");
  const syncHint = el("p", "mg-hint");
  const sync = el("button", "btn");
  sync.type = "button";
  const syncMsg = el("p", "mg-msg");
  syncMsg.setAttribute("role", "status");
  app.append(syncH, syncHint, sync, syncMsg);
  sync.addEventListener("click", async () => {
    if (!await confirmDialog({ title: tr("btn_sync_memberships"), lines: [tr("sync_memberships_confirm"), tr("sync_memberships_hint")], ok: tr("btn_sync_memberships"), cancel: tr("fr_cancel") })) return;
    sync.disabled = true;
    const r = await window.admin.syncMemberships();
    sync.disabled = false;
    syncMsg.className = `mg-msg ${r.ok ? "ok" : "err"}`;
    syncMsg.textContent = r.ok ? syncResultMessage(r.data) : tr("sync_memberships_failed", { detail: r.error });
    await ctx.refresh();
  });

  function accountRows(list: SnapshotAccount[], empty: string): HTMLElement {
    const s = ctx.hub().snapshot!;
    const ul = el("ul", "mg-list");
    if (list.length === 0) ul.append(el("li", "mg-empty", empty));
    for (const a of list) {
      const n = dmCountOf(a.uuid, s.dms);
      const li = el("li", "mg-row");
      li.dataset.kind = "account";
      const text = el("div", "mg-text");
      const name = displayName(a.name);
      text.append(el("span", "mg-name", name), el("span", a.online ? "mg-meta online" : "mg-meta", accountMeta(a.online, n)));
      if (a.description) text.append(el("span", "mg-desc", displayName(a.description, 120)));
      const b = el("button", "btn danger", tr("btn_delete_account"));
      b.type = "button";
      b.dataset.key = `del-acc-${a.uuid}`;
      const del = () => void runDelete({ kind: "account", id: a.uuid, name, channelIds: s.dms.filter((d) => d.members.includes(a.uuid)).map((d) => d.channelId) }, { snapshot: () => ctx.hub().snapshot, refresh: () => ctx.refresh() }, b);
      b.addEventListener("click", del);
      // 우클릭: ID 복사(같은 이름의 계정을 구별) + 계정 삭제
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: tr("fr_menu_copy_id"), run: async () => toast(tr(await copyText(a.uuid) ? "fr_copied" : "fr_copy_failed")) },
          { label: tr("fr_menu_delete_account"), danger: true, run: del },
        ], b);
      });
      li.append(text, b);
      ul.append(li);
    }
    return ul;
  }

  function draw(): void {
    const h = ctx.hub();
    const s = h.snapshot;
    tabs.replaceChildren(...MANAGE_TABS.map((id) => {
      const b = el("button", "mg-tab", tr(TAB_LABEL[id]));
      b.type = "button";
      b.dataset.key = `mg-${id}`;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(id === tab));
      if (id === "security") {
        const news = unseenCount(s?.findings, Number((() => { try { return localStorage.getItem(SECURITY_SEEN_KEY); } catch { return null; } })()) || 0);
        if (news > 0 && tab !== "security") b.append(el("span", "badge", String(news)));
      }
      b.addEventListener("click", () => { tab = id; try { localStorage.setItem(MANAGE_TAB_KEY, id); } catch { /* 기억 못 해도 됨 */ } drawn = ""; update(); });
      if (id === MULTI_TABS[0]) b.classList.add("mg-tab-multi"); // 여기부터 다중 연결
      return b;
    }));
    if (!s) { body.replaceChildren(); return; }
    if (tab === "accounts") {
      const split = splitAccounts(s.accounts, s.dms);
      const peers = el("ul", "mg-list");
      const pr = multiPeers(h.conn);
      if (pr.length === 0) peers.append(el("li", "mg-empty", tr("multi_empty")));
      for (const p of pr) peers.append(el("li", "mg-row", `${displayName(p.name)}${p.detail ? ` · ${displayName(p.detail)}` : ""}`));
      body.replaceChildren(
        el("h3", undefined, tr("heading_accounts")), accountRows(split.local.accounts, tr("no_accounts")),
        el("h3", undefined, tr("heading_conn_accounts")), accountRows(split.multi.accounts, tr("no_conn_accounts")),
        el("h3", undefined, tr("heading_peers")), el("p", "mg-hint", tr("fr_mg_peers_hint")), peers,
      );
    } else if (tab === "limits") {
      body.replaceChildren(form);
    } else if (tab === "lock") {
      body.replaceChildren(lockTab.root);
    } else if (tab === "security") {
      const ul = el("ul", "mg-list");
      if (!s.findings) ul.append(el("li", "mg-empty", tr("security_unsupported")));
      else if (s.findings.length === 0) ul.append(el("li", "mg-empty", tr("security_empty")));
      else for (const f of [...s.findings].reverse()) { // 최근 기록이 위
        const li = el("li", "mg-row");
        li.dataset.kind = "finding";
        const text = el("div", "mg-text");
        text.append(el("span", "mg-meta", new Date(f.ts).toLocaleString(localeOf(getLang()))), el("span", "mg-name", findingSource(f, s.accounts)),
          el("span", "mg-flag", findingCounts(f.counts)), el("span", "mg-desc", displayName(f.preview, 80)));
        li.append(text);
        ul.append(li);
      }
      body.replaceChildren(el("p", "mg-hint", tr("fr_mg_security_hint")), ul);
      // 보았으면 아래 줄의 "새 보안 기록" 수를 0으로(옛 관리 앱과 같은 열쇠)
      const latest = Math.max(0, ...(s.findings ?? []).map((f) => f.ts));
      try { if (Number(localStorage.getItem(SECURITY_SEEN_KEY)) !== latest) { localStorage.setItem(SECURITY_SEEN_KEY, String(latest)); window.dispatchEvent(new Event(SECURITY_SEEN_EVENT)); } } catch { /* 표시만 영향 */ }
    } else if (tab in connTabs) {
      body.replaceChildren(connTabs[tab as keyof typeof connTabs].root);
    } else {
      body.replaceChildren(app);
    }
  }

  function update(): void {
    const h = ctx.hub();
    const s = h.snapshot;
    title.textContent = tr("fr_manage");
    viewer.textContent = tr("btn_open_viewer");
    const files = s?.saveBlocked ?? [];
    blocked.textContent = files.length ? saveBlockedMessage(files) : "";
    blocked.hidden = files.length === 0;
    // 폼: 고치는 중이 아니면 Hub 값으로
    const cfg = s?.config;
    for (const f of [fMax, fBatch]) f.t.textContent = tr(f.key);
    wikiT.textContent = tr("cfg_wiki");
    wikiHint.textContent = tr("cfg_wiki_hint");
    permLegend.textContent = tr("fr_perm_title");
    permHint.textContent = tr("fr_perm_hint");
    for (const b of permBoxes) { b.t.textContent = tr(PERM_LABEL[b.k]); b.l.hidden = cfg?.deletePerms !== undefined && cfg.deletePerms[b.k] === undefined; } // 옛 Hub는 새 칸이 없다
    save.textContent = tr("btn_save");
    perms.hidden = !cfg?.deletePerms; // 옛 Hub
    wikiL.hidden = cfg?.wiki === undefined;
    if (cfg && !dirty && !form.contains(document.activeElement)) {
      fMax.i.value = String(cfg.maxChannelsPerServer);
      fBatch.i.value = String(cfg.inboxMaxBatch);
      wiki.checked = cfg.wiki === true;
      for (const b of permBoxes) b.c.checked = cfg.deletePerms?.[b.k] === true;
    }
    syncH.textContent = tr("sync_memberships_heading");
    syncHint.textContent = tr("sync_memberships_hint");
    sync.textContent = tr("btn_sync_memberships");
    const sig = JSON.stringify([getLang(), tab, s && [s.accounts, s.dms, s.findings, s.config.deletePerms], h.conn?.remoteAccounts, (() => { try { return localStorage.getItem(SECURITY_SEEN_KEY); } catch { return null; } })()]);
    if (sig !== drawn) { drawn = sig; draw(); }
    if (tab === "lock") lockTab.update();
    if (tab in connTabs) connTabs[tab as keyof typeof connTabs].update(); // 입력 칸은 그대로 두고 목록만 바뀐 것을 다시
  }

  /** 다른 곳(아래 줄의 보안 수)에서 탭을 골라 연다. */
  root.addEventListener("manage-tab", (e) => { const t = (e as CustomEvent<ManageTab>).detail; if ((MANAGE_TABS as readonly string[]).includes(t)) { tab = t; drawn = ""; update(); } });
  return { root, update };
}
