// 관리 화면의 다중 연결 탭(지우기 3단계, 결정 E9): 통신(방식 2)·공간(방식 1). 옛 관리 앱의 같은 칸을 옮긴다 —
// Hub와 이야기하는 부분(window.admin.conn*)·검사(parse*)·문구는 그대로 쓴다. 남이 정한 글자(이름·주소·사건)는 textContent로만.
// 입력 칸은 한 번 만들고, 사용자가 고치는 중인 칸은 새로 고침이 덮지 않는다. 초대 코드·토큰은 화면에만 두고 저장하지 않는다.
import { getLang, tr } from "../renderer/lang.js";
import { localeOf } from "../i18n.js";
import {
  backupCandidateLine, backupRestoreConfirm, backupRestoreDone, connErrorMessage, connEventLine, connUnsupportedMessage, displayName, inviteConfirmMessage,
  parseInviteForm, parseJoinCode, parsePruneForm, parseRestoreForm, parseS1CreateForm, parseS1JoinForm, parseServerForm, parseStorageForm, parseSupabaseForm,
  revokeConfirmMessage, serverEnableConfirmMessage, space1LeaveConfirm, space1RevokeConfirm, space1StateLabel, storageStatusLine, verifyResultMessage,
} from "../renderer/view.js";
import type { AdminKey } from "../messages.js";
import type { BackupCandidate, ConnStatus, IpcResult, RestoreInput, RestoreResult, Snapshot } from "../types.js";
import { el } from "./dom.js";
import { confirmDialog } from "./menu.js";
import { runDelete } from "./deleteFlow.js";

export type Ctx = { snapshot: () => Snapshot | null; conn: () => ConnStatus | null; refresh: () => Promise<void> };
export const ask = (text: string, ok: string, danger = false) => confirmDialog({ title: ok, lines: text.split("\n\n"), ok, cancel: tr("fr_cancel"), danger });

/** 이름 붙은 입력 칸. 고치기 시작하면 dirty — 새로 고침이 값을 덮지 않는다. */
export function input(type: "text" | "password" = "text", max = 64): HTMLInputElement {
  const i = el("input");
  i.type = type; i.maxLength = max; i.autocomplete = "off";
  i.addEventListener("input", () => { i.dataset.dirty = "1"; });
  return i;
}
export const setIfClean = (i: HTMLInputElement | HTMLSelectElement, v: string) => { if (i.dataset.dirty !== "1" && document.activeElement !== i) i.value = v; };
export const clean = (...l: (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[]) => { for (const i of l) delete i.dataset.dirty; };
export function labeled(key: AdminKey, field: HTMLElement): { l: HTMLLabelElement; t: HTMLSpanElement; key: AdminKey } {
  const l = el("label", "mg-field"); const t = el("span"); l.append(t, field); return { l, t, key };
}
function button(key: AdminKey, cls = "btn"): HTMLButtonElement & { tkey: AdminKey } {
  const b = el("button", cls) as HTMLButtonElement & { tkey: AdminKey }; b.type = "button"; b.tkey = key; return b;
}
export function codeBox(): { box: HTMLDivElement; area: HTMLTextAreaElement; copy: HTMLButtonElement & { tkey: AdminKey }; msg: HTMLSpanElement; hint: HTMLParagraphElement } {
  const box = el("div", "mg-code"); box.hidden = true;
  const area = el("textarea"); area.readOnly = true; area.rows = 4; area.spellcheck = false;
  const hint = el("p", "mg-hint");
  const copy = button("btn_copy");
  const msg = el("span", "mg-msg");
  copy.addEventListener("click", async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(area.value); ok = true; } catch { area.select(); try { ok = document.execCommand("copy"); } catch { ok = false; } }
    msg.textContent = tr(ok ? "copied" : "copy_failed"); msg.className = `mg-msg ${ok ? "ok" : "err"}`;
  });
  const row = el("div", "mg-actions"); row.append(copy, msg);
  box.append(area, hint, row);
  return { box, area, copy, msg, hint };
}

export interface ConnTab { root: HTMLElement; update(): void }

/** 결과 한 줄 + Hub 호출(옛 앱의 connRun과 같은 규칙: 끝나면 새로 고침, 실패는 통신 오류 문구). */
export function runner(msg: HTMLElement, ctx: Ctx) {
  return async <T>(b: HTMLButtonElement | null, action: () => Promise<IpcResult<T>>, onOk?: (d: T) => string | void): Promise<boolean> => {
    msg.hidden = true;
    if (b) b.disabled = true;
    const r = await action();
    const okText = r.ok ? onOk?.(r.data) : undefined;
    if (b) b.disabled = false;
    await ctx.refresh();
    msg.hidden = false;
    if (!r.ok) { msg.className = "mg-msg err"; msg.textContent = tr("conn_failed", { detail: connErrorMessage(r.code, r.error) }); return false; }
    msg.className = "mg-msg ok"; msg.textContent = okText || tr("conn_done");
    return true;
  };
}

// ───── 통신(방식 2) ─────
export function createCommsTab(ctx: Ctx): ConnTab {
  const root = el("div", "mg-conn");
  const msg = el("p", "mg-msg"); msg.setAttribute("role", "status"); msg.hidden = true;
  const run = runner(msg, ctx);
  const unsupported = el("p", "mg-hint");
  const body = el("div", "mg-conn-body");
  const h = (key: AdminKey) => { const e = el("h3") as HTMLHeadingElement & { tkey?: AdminKey }; e.tkey = key; return e; };
  const hint = (key: AdminKey) => { const e = el("p", "mg-hint") as HTMLParagraphElement & { tkey?: AdminKey }; e.tkey = key; return e; };

  // 내 이름
  const userH = h("conn_user_heading");
  const user = input();
  const userSave = button("btn_save");
  const userHint = hint("conn_user_hint");
  const userRow = el("div", "mg-actions"); userRow.append(user, userSave);
  userSave.addEventListener("click", () => {
    const name = user.value.trim();
    if (!name) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = tr("form_name_empty"); return; }
    clean(user);
    void run(userSave, () => window.admin.connSetUser(name));
  });

  // 통신 서버 켜기·끄기
  const srvH = h("conn_server_heading");
  const srvState = el("p", "mg-meta");
  const port = input(); port.inputMode = "numeric"; port.value = "47900";
  const profile = el("select");
  for (const [v, t] of [["tls13-chacha20", "TLS 1.3 · ChaCha20-Poly1305"], ["tls13-aes256gcm", "TLS 1.3 · AES-256-GCM"]]) { const o = el("option", undefined, t); o.value = v; profile.append(o); }
  profile.addEventListener("change", () => { profile.dataset.dirty = "1"; });
  const space = input();
  const burnL = el("label", "mg-check"); const burn = el("input"); burn.type = "checkbox"; const burnT = el("span"); burnL.append(burn, burnT);
  burn.addEventListener("change", () => { burn.dataset.dirty = "1"; });
  const fPort = labeled("conn_port", port), fProfile = labeled("conn_profile", profile), fSpace = labeled("conn_space", space);
  const enable = button("btn_conn_enable", "btn primary");
  const disable = button("btn_conn_disable", "btn danger");
  const srvRow = el("div", "mg-actions"); srvRow.append(enable, disable);
  enable.addEventListener("click", async () => {
    const parsed = parseServerForm({ port: port.value, profile: profile.value, spaceName: space.value, burnOnJoin: burn.checked });
    if (!parsed.ok) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = parsed.error; return; }
    if (!await ask(serverEnableConfirmMessage(parsed.value.port), tr("btn_conn_enable"))) return; // IP 경고(설계 5.6-1)
    clean(port, profile, space); delete burn.dataset.dirty;
    void run(enable, () => window.admin.connEnableServer(parsed.value));
  });
  disable.addEventListener("click", async () => {
    if (!await ask(tr("conn_disable_confirm"), tr("btn_conn_disable"), true)) return;
    void run(disable, () => window.admin.connDisableServer());
  });

  // 통신 서버·채널 + 공유
  const commsH = h("conn_comms_heading");
  const commsHint = hint("conn_comms_hint");
  const comms = el("ul", "mg-list");
  const newServer = input(); newServer.dataset.ph = "conn_new_server_ph";
  const addServer = button("btn_conn_add_server");
  const saveShared = button("btn_conn_save_shared");
  const addRow = el("div", "mg-actions"); addRow.append(newServer, addServer, saveShared);
  let pendingShared: Set<string> | null = null;
  addServer.addEventListener("click", () => {
    const name = newServer.value.trim();
    if (!name) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = tr("form_name_empty"); return; }
    void run(addServer, () => window.admin.connCreateServer(name), () => { newServer.value = ""; clean(newServer); });
  });
  saveShared.addEventListener("click", () => {
    const ids = pendingShared ? [...pendingShared] : null;
    if (!ids) { msg.hidden = false; msg.className = "mg-msg ok"; msg.textContent = tr("conn_done"); return; }
    void run(saveShared, () => window.admin.connSetShared(ids), () => { pendingShared = null; drawnComms = ""; });
  });

  // 초대
  const invH = h("conn_invite_heading");
  const invLabel = input(), invHost = input("text", 253), invDays = input(); invDays.inputMode = "numeric"; invDays.value = "7";
  const fLabel = labeled("conn_invite_label", invLabel), fHost = labeled("conn_invite_host", invHost), fDays = labeled("conn_invite_days", invDays);
  const hostHint = hint("conn_host_hint");
  const invite = button("btn_conn_invite", "btn primary");
  const invNeeds = el("span", "mg-hint");
  const invRow = el("div", "mg-actions"); invRow.append(invite, invNeeds);
  const invOut = codeBox();
  invite.addEventListener("click", async () => {
    const parsed = parseInviteForm({ label: invLabel.value, host: invHost.value, days: invDays.value });
    if (!parsed.ok) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = parsed.error; return; }
    if (!await ask(inviteConfirmMessage(parsed.value.label, parsed.value.host), tr("btn_conn_invite"))) return; // IP 경고(설계 5.6-1)
    void run(invite, () => window.admin.connCreateInvite(parsed.value), (d) => {
      invOut.area.value = d.code; invOut.msg.textContent = ""; invOut.box.hidden = false; invLabel.value = ""; clean(invLabel);
    });
  });

  // 구성원·참가·참가한 곳·사건
  const memH = h("conn_members_heading");
  const members = el("ul", "mg-list");
  const joinH = h("conn_join_heading");
  const joinCode = el("textarea"); joinCode.rows = 3; joinCode.spellcheck = false;
  const join = button("btn_conn_join", "btn primary");
  join.addEventListener("click", () => {
    const code = parseJoinCode(joinCode.value);
    if (!code) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = tr("form_code_empty"); return; }
    void run(join, () => window.admin.connJoin(code), () => { joinCode.value = ""; return tr("conn_joined_ok"); });
  });
  const joinedH = h("conn_joined_heading");
  const joined = el("ul", "mg-list");
  const evH = h("conn_events_heading");
  const events = el("ul", "mg-list");

  body.append(userH, userRow, userHint, srvH, srvState, fPort.l, fProfile.l, fSpace.l, burnL, srvRow,
    commsH, commsHint, comms, addRow, invH, fLabel.l, fHost.l, hostHint, fDays.l, invRow, invOut.box,
    memH, members, joinH, joinCode, join, joinedH, joined, evH, events);
  root.append(msg, unsupported, body);

  let drawnComms = "", drawnMembers = "", drawnJoined = "", drawnEvents = "";
  const texts = (scope: HTMLElement) => {
    for (const e of scope.querySelectorAll<HTMLElement & { tkey?: AdminKey }>("h3, p.mg-hint, button")) if ((e as { tkey?: AdminKey }).tkey) e.textContent = tr((e as { tkey: AdminKey }).tkey);
  };

  return { root, update: () => {
    const s = ctx.conn();
    texts(root);
    for (const f of [fPort, fProfile, fSpace, fLabel, fHost, fDays]) f.t.textContent = tr(f.key);
    burnT.textContent = tr("conn_burn_label");
    newServer.placeholder = tr("conn_new_server_ph");
    joinCode.placeholder = tr("conn_join_ph");
    invOut.hint.textContent = tr("conn_invite_code_hint");
    invNeeds.textContent = tr("conn_invite_needs_server");
    if (!s) { unsupported.textContent = connUnsupportedMessage(); unsupported.hidden = false; body.hidden = true; return; }
    unsupported.hidden = true; body.hidden = false;
    const on = s.server?.enabled === true;
    setIfClean(user, s.userName ?? "");
    srvState.textContent = on && s.server ? tr("conn_state_on", { port: s.server.port, profile: s.server.profile }) + (s.server.listening ? "" : tr("conn_state_not_listening")) : tr("conn_state_off");
    if (s.server) {
      setIfClean(port, String(s.server.port)); setIfClean(profile, s.server.profile); setIfClean(space, s.server.spaceName);
      if (burn.dataset.dirty !== "1") burn.checked = s.server.burnOnJoin;
    }
    disable.disabled = !on; invite.disabled = !on; invNeeds.hidden = on;
    const shared = pendingShared ?? new Set(s.server?.shared ?? []);
    const lang = getLang();
    const cSig = JSON.stringify([lang, s.comms, [...shared].sort()]);
    if (cSig !== drawnComms) {
      drawnComms = cSig;
      comms.replaceChildren();
      if (s.comms.length === 0) comms.append(el("li", "mg-empty", tr("conn_no_comms")));
      for (const srv of s.comms) {
        const li = el("li", "mg-row mg-col");
        li.dataset.kind = "conn-server";
        const row = el("div", "mg-actions");
        const shareL = el("label", "mg-check"); const box = el("input"); box.type = "checkbox"; box.checked = shared.has(srv.serverId);
        box.addEventListener("change", () => { pendingShared ??= new Set(shared); if (box.checked) pendingShared.add(srv.serverId); else pendingShared.delete(srv.serverId); });
        shareL.append(box, el("span", undefined, tr("conn_share")));
        const chName = input(); chName.placeholder = tr("conn_new_channel_ph");
        const add = button("btn_conn_add_channel"); add.textContent = tr("btn_conn_add_channel");
        add.addEventListener("click", () => {
          const name = chName.value.trim();
          if (!name) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = tr("form_name_empty"); return; }
          void run(add, () => window.admin.connCreateChannel(srv.serverId, name));
        });
        const del = button("btn_delete_server", "btn danger"); del.textContent = tr("btn_delete_server");
        // 지우기는 사이드바와 같은 확인 창·알림(1단계)
        del.addEventListener("click", () => void runDelete({ kind: "comms-server", id: srv.serverId, name: displayName(srv.name), channelIds: srv.channels.map((c) => c.channelId) }, ctx, del));
        row.append(el("span", "mg-name", displayName(srv.name)), shareL, chName, add, del);
        const sub = el("ul", "mg-list mg-sub");
        for (const ch of srv.channels) {
          const cli = el("li", "mg-row"); cli.dataset.kind = "conn-channel";
          const cd = button("btn_delete", "btn danger"); cd.textContent = tr("btn_delete");
          cd.addEventListener("click", () => void runDelete({ kind: "comms-channel", id: ch.channelId, name: displayName(ch.name), serverName: displayName(srv.name), channelIds: [ch.channelId] }, ctx, cd));
          cli.append(el("span", "mg-name", `# ${displayName(ch.name)}`), cd);
          sub.append(cli);
        }
        li.append(row, sub);
        comms.append(li);
      }
    }
    const mSig = JSON.stringify([lang, s.members]);
    if (mSig !== drawnMembers) {
      drawnMembers = mSig;
      members.replaceChildren();
      if (s.members.length === 0) members.append(el("li", "mg-empty", tr("conn_no_members")));
      for (const m of s.members) {
        const li = el("li", "mg-row"); li.dataset.kind = "conn-member";
        const state = m.revoked ? tr("conn_member_revoked") : m.online ? tr("conn_member_online") : tr("conn_member_offline");
        const text = el("div", "mg-text");
        text.append(el("span", "mg-name", displayName(m.userName)), el("span", m.online && !m.revoked ? "mg-meta online" : "mg-meta", `${new Date(m.joinedAt).toLocaleString(localeOf(lang))} · ${state}`));
        li.append(text);
        if (!m.revoked) {
          const b = button("btn_conn_revoke", "btn danger"); b.textContent = tr("btn_conn_revoke");
          b.addEventListener("click", async () => { if (await ask(revokeConfirmMessage(m.userName), tr("btn_conn_revoke"), true)) void run(b, () => window.admin.connRevoke(m.memberId)); });
          li.append(b);
        }
        members.append(li);
      }
    }
    const jSig = JSON.stringify([lang, s.joined]);
    if (jSig !== drawnJoined) {
      drawnJoined = jSig;
      joined.replaceChildren();
      if (s.joined.length === 0) joined.append(el("li", "mg-empty", tr("conn_no_joined")));
      for (const j of s.joined) {
        const li = el("li", "mg-row"); li.dataset.kind = "conn-joined";
        const text = el("div", "mg-text");
        text.append(el("span", "mg-name", displayName(j.spaceName)), el("span", j.connected ? "mg-meta online" : "mg-meta", tr("conn_joined_meta", { host: j.hostUser, state: tr(j.connected ? "conn_connected" : "conn_disconnected") })));
        li.append(text);
        joined.append(li);
      }
    }
    const eSig = JSON.stringify([lang, s.events]);
    if (eSig !== drawnEvents) {
      drawnEvents = eSig;
      events.replaceChildren();
      if (s.events.length === 0) events.append(el("li", "mg-empty", tr("conn_no_events")));
      for (const e of [...s.events].reverse()) { // 최근이 위
        const li = el("li", "mg-row"); li.dataset.kind = "conn-event";
        const text = el("div", "mg-text");
        text.append(el("span", "mg-meta", new Date(e.ts).toLocaleString(localeOf(lang))), el("span", undefined, connEventLine(e)));
        li.append(text);
        events.append(li);
      }
    }
  } };
}

// ───── 공간(방식 1) ─────
export function createSpaceTab(ctx: Ctx): ConnTab {
  const root = el("div", "mg-conn");
  const msg = el("p", "mg-msg"); msg.setAttribute("role", "status"); msg.hidden = true;
  const run = runner(msg, ctx);
  const intro = el("p", "mg-hint");
  const listH = el("h3");
  const list = el("ul", "mg-list");
  const invOut = codeBox();
  const createH = el("h3");
  const createHint = el("p", "mg-hint");
  const name = input(), repo = input("text", 141), token = input("password", 500), interval = input(); interval.inputMode = "numeric"; interval.value = "30";
  const server = el("select");
  server.addEventListener("change", () => { server.dataset.dirty = "1"; });
  const fName = labeled("s1_space_name", name), fServer = labeled("s1_local_server", server), fRepo = labeled("s1_repo", repo), fToken = labeled("s1_token", token), fInt = labeled("s1_interval", interval);
  const create = el("button", "btn primary"); create.type = "button";
  const joinH = el("h3");
  const joinCode = el("textarea"); joinCode.rows = 3; joinCode.spellcheck = false;
  const joinToken = input("password", 500);
  const fJoinToken = labeled("s1_token", joinToken);
  const join = el("button", "btn primary"); join.type = "button";
  root.append(msg, intro, listH, list, invOut.box, createH, createHint, fName.l, fServer.l, fRepo.l, fToken.l, fInt.l, create, joinH, joinCode, fJoinToken.l, join);

  create.addEventListener("click", () => {
    const parsed = parseS1CreateForm({ spaceName: name.value, localServerId: server.value, repo: repo.value, token: token.value, intervalSec: interval.value });
    if (!parsed.ok) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = parsed.error; return; }
    clean(name, repo, interval, server);
    void run(create, () => window.admin.connS1Create(parsed.value), () => { token.value = ""; name.value = ""; clean(token); });
  });
  join.addEventListener("click", () => {
    const parsed = parseS1JoinForm({ code: joinCode.value, token: joinToken.value });
    if (!parsed.ok) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = parsed.error; return; }
    void run(join, () => window.admin.connS1Join(parsed.value), () => { joinToken.value = ""; joinCode.value = ""; clean(joinToken); return tr("s1_join_ok"); });
  });

  let drawnServers = "", drawnList = "";
  return { root, update: () => {
    const s = ctx.conn();
    const snap = ctx.snapshot();
    const lang = getLang();
    intro.textContent = tr("s1_intro"); listH.textContent = tr("s1_list_heading"); createH.textContent = tr("s1_create_heading"); createHint.textContent = tr("s1_create_hint");
    for (const f of [fName, fServer, fRepo, fToken, fInt, fJoinToken]) f.t.textContent = tr(f.key);
    create.textContent = tr("btn_s1_create"); joinH.textContent = tr("s1_join_heading"); join.textContent = tr("btn_s1_join"); joinCode.placeholder = tr("s1_join_ph");
    invOut.hint.textContent = tr("conn_invite_code_hint"); invOut.copy.textContent = tr("btn_copy");
    const servers = snap?.servers ?? [];
    const sv = JSON.stringify(servers.map((x) => [x.id, x.name]));
    if (sv !== drawnServers) {
      drawnServers = sv;
      const keep = server.value;
      server.replaceChildren(...servers.map((x) => { const o = el("option", undefined, displayName(x.name)); o.value = x.id; return o; }));
      if (servers.some((x) => x.id === keep)) server.value = keep;
    }
    if (!s) { if (drawnList !== "x") { drawnList = "x"; list.replaceChildren(el("li", "mg-empty", connUnsupportedMessage())); } return; }
    const sig = JSON.stringify([lang, s.spaces1]);
    if (sig === drawnList) return;
    drawnList = sig;
    list.replaceChildren();
    if (s.spaces1.length === 0) list.append(el("li", "mg-empty", tr("s1_no_spaces")));
    for (const sp of s.spaces1) {
      const li = el("li", "mg-row mg-col"); li.dataset.kind = "s1-space";
      const row = el("div", "mg-actions");
      const at = sp.lastSyncAt ? new Date(sp.lastSyncAt).toLocaleString(localeOf(lang)) : tr("s1_never");
      row.append(el("span", "mg-name", displayName(sp.spaceName)), el("span", sp.state === "active" ? "mg-meta online" : "mg-meta", space1StateLabel(sp.role, sp.state)),
        el("span", "mg-meta", tr("s1_meta", { repo: sp.repo, epoch: sp.epoch, at })));
      if (sp.lastError) row.append(el("span", "mg-flag", connErrorMessage(sp.lastError, sp.lastError)));
      const sync = el("button", "btn", tr("btn_s1_sync")); sync.type = "button";
      sync.addEventListener("click", () => void run(sync, () => window.admin.connS1SyncNow(sp.spaceId)));
      row.append(sync);
      if (sp.role === "owner" && sp.state === "active") {
        const label = input(); label.placeholder = tr("s1_invite_label_ph");
        const inv = el("button", "btn", tr("btn_s1_invite")); inv.type = "button";
        inv.addEventListener("click", () => {
          const n = label.value.trim();
          if (!n) { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = tr("form_label_invalid"); return; }
          void run(inv, () => window.admin.connS1Invite(sp.spaceId, n, 7 * 86_400_000), (code) => { invOut.area.value = code; invOut.msg.textContent = ""; invOut.box.hidden = false; });
        });
        row.append(label, inv);
      }
      const leave = el("button", "btn danger", tr("btn_s1_leave")); leave.type = "button";
      leave.addEventListener("click", async () => { if (await ask(space1LeaveConfirm(sp.spaceName), tr("btn_s1_leave"), true)) void run(leave, () => window.admin.connS1Leave(sp.spaceId)); });
      row.append(leave);
      const sub = el("ul", "mg-list mg-sub");
      for (const m of sp.members) {
        const mli = el("li", "mg-row"); mli.dataset.kind = "s1-member";
        mli.append(el("span", "mg-name", `${displayName(m.userName)}${m.me ? ` ${tr("s1_me")}` : ""}`), el("span", "mg-meta", m.hubId));
        if (m.revoked) mli.append(el("span", "mg-flag", tr("s1_state_revoked")));
        else if (sp.role === "owner" && !m.me) {
          const b = el("button", "btn danger", tr("btn_s1_revoke")); b.type = "button";
          b.addEventListener("click", async () => { if (await ask(space1RevokeConfirm(m.userName), tr("btn_s1_revoke"), true)) void run(b, () => window.admin.connS1Revoke(sp.spaceId, m.hubId)); });
          mli.append(b);
        }
        sub.append(mli);
      }
      li.append(row, sub);
      list.append(li);
    }
  } };
}

// ───── 저장소·백업(지우기 4단계) ─────
// 토큰·키·복구 키는 보낸 뒤 칸을 비운다(화면이 오래 들고 있지 않게). 지우기(해제)·정리 켜기·백업 가져오기는 앱 안 확인 창.
export function createStorageTab(ctx: Ctx): ConnTab {
  const root = el("div", "mg-conn");
  const msg = el("p", "mg-msg"); msg.setAttribute("role", "status"); msg.hidden = true;
  const run = runner(msg, ctx);
  const err = (t: string) => { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = t; };
  const unsupported = el("p", "mg-hint");
  const body = el("div", "mg-conn-body");
  const head = el("h3"), hint = el("p", "mg-hint"), state = el("p", "mg-meta");
  // 종류 고르기
  const kindSel = el("select");
  const kindOpt = (v: string) => { const o = el("option"); o.value = v; return o; };
  const kGh = kindOpt("github"), kSb = kindOpt("supabase");
  kindSel.append(kGh, kSb);
  const fKind = labeled("storage_kind", kindSel);
  // GitHub
  const repo = input("text", 141), token = input("password", 500), ghInt = input(); ghInt.inputMode = "numeric"; ghInt.value = "5";
  const fRepo = labeled("storage_repo", repo), fToken = labeled("storage_token", token), fGhInt = labeled("storage_interval", ghInt);
  // Supabase
  const sbHint = el("p", "mg-hint");
  const url = input("text", 200), key = input("password", 1000), bucket = input("text", 63), sbInt = input(); sbInt.inputMode = "numeric"; sbInt.value = "5";
  const fUrl = labeled("supabase_url", url), fKey = labeled("supabase_key", key), fBucket = labeled("supabase_bucket", bucket), fSbInt = labeled("storage_interval", sbInt);
  const gh = el("div", "mg-conn"); gh.append(fRepo.l, fToken.l, fGhInt.l);
  const sb = el("div", "mg-conn"); sb.append(sbHint, fUrl.l, fKey.l, fBucket.l, fSbInt.l);
  const setBtn = el("button", "btn primary"); setBtn.type = "button";
  const upload = el("button", "btn"); upload.type = "button";
  const verify = el("button", "btn"); verify.type = "button";
  const clear = el("button", "btn danger"); clear.type = "button";
  const acts = el("div", "mg-actions"); acts.append(setBtn, upload, verify, clear);
  const showKind = () => { const supa = kindSel.value === "supabase"; gh.hidden = supa; sb.hidden = !supa; };
  kindSel.addEventListener("change", () => { kindSel.dataset.dirty = "1"; showKind(); });
  showKind();
  // 복구 키(설정한 직후 한 번만 보인다)
  const recBox = codeBox(); recBox.area.rows = 2;
  const recTitle = el("p", "mg-name");
  recBox.box.prepend(recTitle);
  const verifyOut = el("p", "mg-meta");
  // 정리 규칙
  const pruneH = el("p", "mg-name");
  const pruneL = el("label", "mg-check"); const pruneOn = el("input"); pruneOn.type = "checkbox"; const pruneT = el("span"); pruneL.append(pruneOn, pruneT);
  pruneOn.addEventListener("change", () => { pruneOn.dataset.dirty = "1"; });
  const days = input(); days.inputMode = "numeric"; days.value = "30";
  const fDays = labeled("prune_days", days);
  const pruneSave = el("button", "btn"); pruneSave.type = "button";
  // 백업 가져오기
  const rH = el("h3"), rHint = el("p", "mg-hint");
  const rKind = el("select"); const rkGh = kindOpt("github"), rkSb = kindOpt("supabase"); rKind.append(rkGh, rkSb);
  const fRKind = labeled("storage_kind", rKind);
  const rRepo = input("text", 141), rToken = input("password", 500), rUrl = input("text", 200), rKey = input("password", 1000), rBucket = input("text", 63);
  const fRRepo = labeled("storage_repo", rRepo), fRToken = labeled("storage_token", rToken), fRUrl = labeled("supabase_url", rUrl), fRKey = labeled("supabase_key", rKey), fRBucket = labeled("supabase_bucket", rBucket);
  const rGh = el("div", "mg-conn"); rGh.append(fRRepo.l, fRToken.l);
  const rSb = el("div", "mg-conn"); rSb.append(fRUrl.l, fRKey.l, fRBucket.l); rSb.hidden = true;
  rKind.addEventListener("change", () => { const supa = rKind.value === "supabase"; rGh.hidden = supa; rSb.hidden = !supa; });
  const rRecovery = el("textarea"); rRecovery.rows = 2; rRecovery.spellcheck = false; rRecovery.autocomplete = "off";
  const fRRecovery = labeled("brestore_recovery", rRecovery);
  const rName = input(); rName.dataset.auto = "1";
  rName.addEventListener("input", () => { delete rName.dataset.auto; });
  const fRName = labeled("brestore_name", rName);
  const scan = el("button", "btn primary"); scan.type = "button";
  const cands = el("ul", "mg-list");
  const rResult = el("p", "mg-meta");
  body.append(head, hint, state, fKind.l, gh, sb, acts, recBox.box, verifyOut, pruneH, pruneL, fDays.l, pruneSave,
    rH, rHint, fRKind.l, rGh, rSb, fRRecovery.l, fRName.l, scan, cands, rResult);
  root.append(msg, unsupported, body);

  setBtn.addEventListener("click", () => {
    if (kindSel.value === "supabase") {
      const parsed = parseSupabaseForm({ url: url.value, key: key.value, bucket: bucket.value, intervalMin: sbInt.value });
      if (!parsed.ok) { err(parsed.error); return; }
      clean(url, bucket, sbInt, kindSel);
      void run(setBtn, () => window.admin.connStorageSetSupabase(parsed.value), (d) => { key.value = ""; clean(key); showRecovery(d.recoveryKey); });
    } else {
      const parsed = parseStorageForm({ repo: repo.value, token: token.value, intervalMin: ghInt.value });
      if (!parsed.ok) { err(parsed.error); return; }
      clean(repo, ghInt, kindSel);
      void run(setBtn, () => window.admin.connStorageSet(parsed.value), (d) => { token.value = ""; clean(token); showRecovery(d.recoveryKey); });
    }
  });
  const showRecovery = (k: string) => { recBox.area.value = k; recBox.msg.textContent = ""; recBox.box.hidden = false; };
  upload.addEventListener("click", () => void run(upload, () => window.admin.connStorageUploadNow(), (d) => tr("storage_uploaded_ok", d)));
  verify.addEventListener("click", () => { verifyOut.textContent = ""; void run(verify, () => window.admin.connStorageVerify(), (d) => { verifyOut.textContent = verifyResultMessage(d); return verifyResultMessage(d); }); });
  clear.addEventListener("click", async () => {
    if (!await ask(tr("storage_clear_confirm"), tr("btn_storage_clear"), true)) return;
    void run(clear, () => window.admin.connStorageClear(), () => { recBox.box.hidden = true; recBox.area.value = ""; });
  });
  pruneSave.addEventListener("click", async () => {
    const parsed = parsePruneForm({ enabled: pruneOn.checked, days: days.value });
    if (!parsed.ok) { err(parsed.error); return; }
    // 켤 때만 묻는다(휴지통을 거치지 않는 삭제) — 옛 앱과 같은 규칙
    if (parsed.value.enabled && !await ask(tr("prune_confirm", { days: parsed.value.days }), tr("btn_prune_save"), true)) return;
    clean(days); delete pruneOn.dataset.dirty;
    void run(pruneSave, () => window.admin.connStoragePruneSet(parsed.value));
  });

  let scanned: { list: BackupCandidate[]; input: RestoreInput } | null = null;
  let done: RestoreResult | null = null;
  const clearSecrets = () => { rToken.value = ""; rKey.value = ""; rRecovery.value = ""; };
  const drawCands = () => {
    cands.replaceChildren();
    rResult.textContent = done ? backupRestoreDone(done) : "";
    if (!scanned) return;
    const { list, input: inp } = scanned;
    if (list.length === 0) cands.append(el("li", "mg-empty", tr("brestore_none")));
    for (const c of list) {
      const li = el("li", "mg-row"); li.dataset.kind = "backup-candidate";
      const text = el("div", "mg-text"); text.append(el("span", "mg-name", backupCandidateLine(c)), el("span", "mg-meta", c.hubId));
      const b = el("button", "btn", tr("btn_brestore_import")); b.type = "button";
      b.addEventListener("click", async () => {
        if (!await ask(backupRestoreConfirm(inp.serverName, c), tr("btn_brestore_import"))) return;
        void run(b, () => window.admin.connRestore({ ...inp, spaceId: c.spaceId, hubId: c.hubId }), (r) => { done = r; scanned = null; drawCands(); clearSecrets(); return backupRestoreDone(r); });
      });
      li.append(text, b);
      cands.append(li);
    }
  };
  scan.addEventListener("click", () => {
    const parsed = parseRestoreForm({ kind: rKind.value, repo: rRepo.value, token: rToken.value, url: rUrl.value, key: rKey.value, bucket: rBucket.value, recoveryKey: rRecovery.value, serverName: rName.value });
    if (!parsed.ok) { err(parsed.error); return; }
    const inp = parsed.value;
    done = null;
    void run(scan, () => window.admin.connRestoreScan(inp), (list) => { scanned = { list, input: inp }; drawCands(); });
  });

  let lang = "";
  return { root, update: () => {
    const s = ctx.conn();
    head.textContent = tr("storage_heading"); hint.textContent = tr("storage_hint");
    kGh.textContent = rkGh.textContent = tr("storage_kind_github"); kSb.textContent = rkSb.textContent = tr("storage_kind_supabase");
    for (const f of [fKind, fRepo, fToken, fGhInt, fUrl, fKey, fBucket, fSbInt, fDays, fRKind, fRRepo, fRToken, fRUrl, fRKey, fRBucket, fRRecovery, fRName]) f.t.textContent = tr(f.key);
    sbHint.textContent = tr("supabase_hint");
    setBtn.textContent = tr("btn_storage_set"); upload.textContent = tr("btn_storage_upload"); verify.textContent = tr("btn_storage_verify"); clear.textContent = tr("btn_storage_clear");
    recTitle.textContent = tr("storage_recovery_title"); recBox.hint.textContent = tr("storage_recovery_hint"); recBox.copy.textContent = tr("btn_copy");
    pruneH.textContent = tr("prune_heading"); pruneT.textContent = tr("prune_enabled"); pruneSave.textContent = tr("btn_prune_save");
    rH.textContent = tr("brestore_heading"); rHint.textContent = tr("brestore_hint"); scan.textContent = tr("btn_brestore_scan");
    if (rName.dataset.auto === "1" && (lang !== getLang() || !rName.value)) rName.value = tr("brestore_default_name"); // 고치지 않았으면 언어를 따라
    if (lang !== getLang()) { lang = getLang(); drawCands(); }
    if (!s) { unsupported.textContent = connUnsupportedMessage(); unsupported.hidden = false; body.hidden = true; return; }
    unsupported.hidden = true; body.hidden = false;
    const sto = s.storage;
    state.textContent = sto ? storageStatusLine(sto) : tr("storage_off");
    for (const b of [upload, verify, clear, pruneSave]) b.disabled = !sto?.configured;
    if (sto?.configured && sto.prune) {
      if (pruneOn.dataset.dirty !== "1") pruneOn.checked = sto.prune.enabled;
      setIfClean(days, String(sto.prune.days));
    }
    if (sto?.configured && sto.kind && kindSel.dataset.dirty !== "1" && kindSel.value !== sto.kind) { kindSel.value = sto.kind; showKind(); }
    if (sto?.configured && sto.kind === "supabase") { setIfClean(url, sto.url ?? ""); setIfClean(bucket, sto.bucket ?? ""); setIfClean(sbInt, String(sto.intervalMin ?? 5)); }
    if (sto?.configured && sto.kind !== "supabase") { setIfClean(repo, sto.repo ?? ""); setIfClean(ghInt, String(sto.intervalMin ?? 5)); }
  } };
}
