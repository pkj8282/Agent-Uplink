// 관리 화면의 망 탭(방식 3, 지우기 5단계). 옛 관리 앱의 같은 칸을 옮긴다 — Hub 호출·검사·문구 그대로, window.confirm 대신 앱 안 확인 창.
// 자주 안 쓰는 것(인증 코드·운영 방식·총괄 명령)은 "고급"으로 접는다(옛 앱과 같음). 남이 정한 글자는 textContent로만.
import { getLang, tr } from "../renderer/lang.js";
import {
  connUnsupportedMessage, displayName, meshAcceptConfirm, meshCandidateConfirm, meshCandidateRejectConfirm, meshCaseLabel, meshCommandConfirm, meshCommandWhat,
  meshForgetConfirm, meshInviteConfirm, meshRemoveConfirm, meshUnacceptConfirm, meshUploadLine, parseInviteForm, parseJoinCode, parseMeshCaseForm,
  parseVerifyCodeInput, parseVerifyLabel,
} from "../renderer/view.js";
import type { AdminKey } from "../messages.js";
import type { MeshCommand, MeshStatus } from "../types.js";
import { el } from "./dom.js";
import { ask, codeBox, input, labeled, runner, type ConnTab, type Ctx } from "./connTabs.js";

export function createMeshTab(ctx: Ctx): ConnTab {
  const root = el("div", "mg-conn");
  const msg = el("p", "mg-msg"); msg.setAttribute("role", "status"); msg.hidden = true;
  const run = runner(msg, ctx);
  const err = (t: string) => { msg.hidden = false; msg.className = "mg-msg err"; msg.textContent = t; };
  const keyed: [HTMLElement, AdminKey][] = []; // 언어가 바뀌면 다시 넣을 문구
  const T = <E extends HTMLElement>(e: E, key: AdminKey): E => { keyed.push([e, key]); return e; };
  const h = (key: AdminKey, tag: "h3" | "h4" = "h3") => T(el(tag), key);
  const p = (key: AdminKey) => T(el("p", "mg-hint"), key);
  const btn = (key: AdminKey, cls = "btn") => { const b = T(el("button", cls), key); b.type = "button"; return b; };
  let m: MeshStatus | null = null;
  const nameOf = (id: string) => (m && id === m.self ? tr("mesh_self") : m?.servers.find((s) => s.spaceId === id)?.spaceName ?? m?.links.find((l) => l.spaceId === id)?.spaceName ?? id);
  const chName = (origin: string, ch: string) => m?.channels?.find((x) => x.spaceId === origin)?.channels.find((c) => c.id === ch)?.name ?? "";
  const fill = (sel: HTMLSelectElement, items: [string, string][]) => {
    const keep = sel.value;
    sel.replaceChildren(...items.map(([v, l]) => { const o = el("option", undefined, l); o.value = v; return o; }));
    if (items.some(([v]) => v === keep)) sel.value = keep;
  };

  const intro = p("mesh_intro");
  const unavailable = el("p", "mg-hint");
  const body = el("div", "mg-conn-body");
  const links = el("ul", "mg-list"), servers = el("ul", "mg-list"), cands = el("ul", "mg-list");
  const shared = el("div", "mg-conn");
  let pendingShared: string[] | null = null;
  const saveShared = btn("btn_mesh_save_shared");
  saveShared.addEventListener("click", () => { const ids = pendingShared ?? m?.shared ?? []; void run(saveShared, () => window.admin.connMeshSetShared(ids), () => { pendingShared = null; drawn = ""; }); });
  // 초대·참가
  const invLabel = input(), invHost = input("text", 253), invDays = input(); invDays.inputMode = "numeric"; invDays.value = "7";
  const fLabel = labeled("mesh_inv_label", invLabel), fHost = labeled("conn_invite_host", invHost), fDays = labeled("conn_invite_days", invDays);
  const invite = btn("btn_mesh_invite", "btn primary");
  const invOut = codeBox();
  invite.addEventListener("click", async () => {
    const parsed = parseInviteForm({ label: invLabel.value, host: invHost.value, days: invDays.value });
    if (!parsed.ok) { err(parsed.error); return; }
    if (!await ask(meshInviteConfirm(parsed.value.label, parsed.value.host), tr("btn_mesh_invite"))) return; // IP 경고(설계 5.6-1)
    void run(invite, () => window.admin.connMeshInvite(parsed.value.label, parsed.value.host, parsed.value.expiresInMs), (d) => { invOut.area.value = d.code; invOut.msg.textContent = ""; invOut.box.hidden = false; invLabel.value = ""; });
  });
  const joinCode = el("textarea"); joinCode.rows = 3; joinCode.spellcheck = false;
  const join = btn("btn_mesh_join", "btn primary");
  join.addEventListener("click", () => {
    const code = parseJoinCode(joinCode.value);
    if (!code) { err(tr("form_code_empty")); return; }
    void run(join, () => window.admin.connMeshJoin(code), () => { joinCode.value = ""; return tr("mesh_join_ok"); });
  });

  // ───── 고급(접힘) ─────
  const adv = el("details", "mg-advanced");
  const advSum = T(el("summary"), "mesh_advanced");
  const vLabel = input();
  const fVLabel = labeled("mesh_verify_label", vLabel);
  const vCreate = btn("btn_mesh_verify_create");
  const vOut = codeBox(); vOut.area.rows = 3;
  vCreate.addEventListener("click", () => {
    const parsed = parseVerifyLabel(vLabel.value);
    if (!parsed.ok) { err(parsed.error); return; }
    void run(vCreate, () => window.admin.connMeshVerifyCreate(parsed.value), (code) => { vOut.area.value = code; vOut.msg.textContent = ""; vOut.box.hidden = false; vLabel.value = ""; });
  });
  const managed = el("ul", "mg-list");
  const vInput = el("textarea"); vInput.rows = 3; vInput.spellcheck = false; vInput.autocomplete = "off";
  const vRegister = btn("btn_mesh_verify_register");
  vRegister.addEventListener("click", () => {
    const parsed = parseVerifyCodeInput(vInput.value);
    if (!parsed.ok) { err(parsed.error); return; }
    void run(vRegister, () => window.admin.connMeshVerifyRegister(parsed.value), () => { vInput.value = ""; });
  });
  const held = el("ul", "mg-list");
  // 운영 방식
  const kase = el("select");
  const kOpt = (v: string, key: AdminKey) => { const o = T(el("option"), key); o.value = v; return o; };
  kase.append(kOpt("distributed", "case_distributed"), kOpt("main", "case_main"), kOpt("single", "case_single"));
  const caseMain = el("select");
  const fMain = labeled("mesh_case_main", caseMain);
  const standby = el("fieldset", "mg-perms");
  const standbyLegend = T(el("legend"), "mesh_case_standby");
  const standbyList = el("div", "mg-conn");
  standby.append(standbyLegend, standbyList);
  let caseDirty = false;
  for (const e of [kase, caseMain, standby]) e.addEventListener("change", () => { caseDirty = true; });
  const caseSave = btn("btn_mesh_save_case");
  const caseCmd = btn("btn_mesh_cmd_case");
  const caseFromForm = () => parseMeshCaseForm({ kase: kase.value, main: caseMain.value, standby: [...standbyList.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((x) => x.checked).map((x) => x.value) });
  caseSave.addEventListener("click", () => {
    const parsed = caseFromForm();
    if (!parsed.ok) { err(parsed.error); return; }
    caseDirty = false;
    void run(caseSave, () => window.admin.connMeshSetCase(parsed.value));
  });
  const effective = el("p", "mg-hint"), upload = el("p", "mg-hint");
  // 총괄·명령
  const declare = el("button", "btn"); declare.type = "button";
  const isCoord = el("span", "mg-meta");
  const coords = el("ul", "mg-list");
  const cmdBox = el("div", "mg-conn");
  const cmdType = el("select");
  cmdType.append(kOpt("cut", "cmd_cut"), kOpt("unshare", "cmd_unshare"), kOpt("noWrite", "cmd_nowrite"));
  const cmdTarget = el("select");
  const fTarget = labeled("mesh_cmd_target", cmdTarget);
  const cmdUser = input();
  const fUser = labeled("mesh_cmd_hubuser", cmdUser);
  const cmdSend = btn("btn_mesh_cmd", "btn danger");
  const effects = el("ul", "mg-list");
  const targets = () => {
    if (!m) return;
    if (cmdType.value === "unshare") {
      const items: [string, string][] = [];
      for (const x of m.channels ?? []) for (const c of x.channels) items.push([`${x.spaceId}|${c.id}`, `${nameOf(x.spaceId)} / ${c.name}`]);
      fill(cmdTarget, items);
    } else fill(cmdTarget, m.servers.map((s): [string, string] => [s.spaceId, s.spaceName]));
    fUser.l.hidden = cmdType.value !== "noWrite";
  };
  cmdType.addEventListener("change", targets);
  const sendCmd = async (b: HTMLButtonElement, cmd: MeshCommand) => {
    if (!await ask(meshCommandConfirm(meshCommandWhat(cmd, nameOf, chName)), tr("btn_mesh_cmd"), true)) return;
    void run(b, () => window.admin.connMeshCommand(cmd));
  };
  caseCmd.addEventListener("click", () => { const parsed = caseFromForm(); if (!parsed.ok) { err(parsed.error); return; } void sendCmd(caseCmd, { type: "case", choice: parsed.value }); });
  cmdSend.addEventListener("click", () => {
    const target = cmdTarget.value;
    if (!target) { err(tr("form_mesh_target_invalid")); return; }
    const user = cmdUser.value.trim();
    let cmd: MeshCommand;
    if (cmdType.value === "unshare") { const [origin, ch] = target.split("|"); cmd = { type: "unshare", target: origin, ch }; }
    else if (cmdType.value === "noWrite") cmd = { type: "noWrite", entry: target, ...(user ? { hubUser: user } : {}) };
    else cmd = { type: "cut", target };
    void sendCmd(cmdSend, cmd);
  });
  declare.addEventListener("click", async () => {
    const on = !(m?.gov?.coordinator === true);
    if (!await ask(tr(on ? "mesh_declare_confirm" : "mesh_undeclare_confirm"), tr(on ? "btn_mesh_declare" : "btn_mesh_undeclare"), !on)) return;
    void run(declare, () => window.admin.connMeshCoordinator(on));
  });
  cmdBox.append(h("mesh_cmd_heading", "h4"), cmdType, fTarget.l, fUser.l, cmdSend);
  const caseActs = el("div", "mg-actions"); caseActs.append(caseSave, caseCmd);
  const declRow = el("div", "mg-actions"); declRow.append(declare, isCoord);
  adv.append(advSum, h("mesh_verify_heading"), p("mesh_verify_hint"), h("mesh_verify_managed", "h4"), fVLabel.l, vCreate, vOut.box, managed,
    h("mesh_verify_held", "h4"), vInput, vRegister, held, h("mesh_case_heading"), p("mesh_case_hint"), kase, fMain.l, standby, caseActs, effective, upload,
    h("mesh_coord_heading"), p("mesh_coord_hint"), declRow, h("mesh_coordinators", "h4"), coords, cmdBox, h("mesh_effects_heading", "h4"), effects);
  body.append(h("mesh_links_heading"), links, h("mesh_servers_heading"), servers, h("mesh_cand_heading"), p("mesh_cand_hint"), cands,
    h("mesh_shared_heading"), p("mesh_shared_hint"), shared, saveShared, h("mesh_invite_heading"), p("mesh_invite_hint"), fLabel.l, fHost.l, p("conn_host_hint"), fDays.l, invite, invOut.box,
    h("mesh_join_heading"), joinCode, join, adv);
  root.append(msg, intro, unavailable, body);

  const row = (kind: string, ...parts: (Node | string)[]) => { const li = el("li", "mg-row"); li.dataset.kind = kind; const t = el("div", "mg-text"); t.append(...parts); li.append(t); return li; };
  const sp = (cls: string, text: string) => el("span", cls, text);
  const act = (key: AdminKey, danger: boolean, onClick: (b: HTMLButtonElement) => void) => { const b = el("button", danger ? "btn danger" : "btn", tr(key)); b.type = "button"; b.addEventListener("click", () => onClick(b)); return b; };

  let drawn = "";
  function draw(): void {
    if (!m) return;
    const mm = m;
    links.replaceChildren(...(mm.links.length ? mm.links.map((l) => {
      const li = row("mesh-link", sp("mg-name", displayName(l.spaceName)), sp("mg-meta", tr(l.dir === "out" ? "mesh_dir_out" : "mesh_dir_in")),
        sp(l.connected ? "mg-meta online" : "mg-meta", tr(l.connected ? "mesh_connected" : "mesh_disconnected")), sp("mg-meta", tr("mesh_fp", { fp: l.fingerprint })));
      li.append(act("btn_mesh_remove", true, async (b) => { if (await ask(meshRemoveConfirm(l.spaceName), tr("btn_mesh_remove"), true)) void run(b, () => window.admin.connMeshRemove(l.spaceId)); }));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_no_links"))]));
    servers.replaceChildren(...(mm.servers.length ? mm.servers.map((s) => {
      const li = row("mesh-server", sp("mg-name", displayName(s.spaceName)), sp("mg-meta", tr("mesh_channels", { n: s.channelCount })), sp("mg-meta", tr(s.direct ? "mesh_direct" : "mesh_indirect")));
      if (!s.direct) li.append(act("btn_mesh_server_forget", true, async (b) => { if (await ask(meshForgetConfirm(s.spaceName), tr("btn_mesh_server_forget"), true)) void run(b, () => window.admin.connMeshServerReject(s.spaceId)); }));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_no_servers"))]));
    cands.replaceChildren(...((mm.candidates ?? []).length ? (mm.candidates ?? []).map((c) => {
      const li = row("mesh-candidate", sp("mg-name", displayName(c.spaceName)), sp("mg-meta", tr("mesh_cand_via", { name: c.viaName })), sp("mg-meta", tr("mesh_fp", { fp: c.fingerprint })), ...(c.warning ? [sp("mg-flag", tr("mesh_cand_warning"))] : []));
      li.append(act("btn_mesh_cand_accept", false, async (b) => { if (await ask(meshCandidateConfirm(c.spaceName, c.fingerprint, c.warning), tr("btn_mesh_cand_accept"))) void run(b, () => window.admin.connMeshServerAccept(c.origin)); }),
        act("btn_mesh_cand_reject", true, async (b) => { if (await ask(meshCandidateRejectConfirm(c.spaceName), tr("btn_mesh_cand_reject"), true)) void run(b, () => window.admin.connMeshServerReject(c.origin)); }));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_cand_none"))]));
    const chosen = new Set(pendingShared ?? mm.shared);
    shared.replaceChildren(...(ctx.conn()?.comms ?? []).map((s) => {
      const lab = el("label", "mg-check"); const box = el("input"); box.type = "checkbox"; box.value = s.serverId; box.checked = chosen.has(s.serverId);
      box.addEventListener("change", () => { pendingShared = [...shared.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((x) => x.checked).map((x) => x.value); });
      lab.append(box, el("span", undefined, displayName(s.name)));
      return lab;
    }));
    managed.replaceChildren(...((mm.verify?.managed ?? []).length ? (mm.verify?.managed ?? []).map((v) => {
      const li = row("mesh-verify", sp("mg-name", displayName(v.label)), sp("mg-meta", v.boundName ? tr("mesh_verify_bound", { name: v.boundName }) : tr("mesh_verify_unused")));
      li.append(act("btn_mesh_verify_delete", true, async (b) => { if (await ask(tr("mesh_verify_delete_confirm"), tr("btn_mesh_verify_delete"), true)) void run(b, () => window.admin.connMeshVerifyDelete("managed", v.cid)); }));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_verify_none"))]));
    held.replaceChildren(...((mm.verify?.held ?? []).length ? (mm.verify?.held ?? []).map((v) => {
      const li = row("mesh-held", sp("mg-name", tr("mesh_verify_issuer", { name: v.issuerName })));
      li.append(act("btn_mesh_verify_delete", true, (b) => void run(b, () => window.admin.connMeshVerifyDelete("held", v.cid))));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_verify_none"))]));
    const g = mm.gov;
    const all: [string, string][] = [[mm.self, tr("mesh_self")], ...mm.servers.map((s): [string, string] => [s.spaceId, s.spaceName])];
    if (g && !caseDirty) {
      kase.value = g.choice.case;
      fill(caseMain, all);
      if (g.choice.main) caseMain.value = g.choice.main;
      standbyList.replaceChildren(...all.map(([id, label]) => {
        const lab = el("label", "mg-check"); const box = el("input"); box.type = "checkbox"; box.value = id; box.checked = g.choice.standby.includes(id);
        lab.append(box, el("span", undefined, label)); return lab;
      }));
    }
    effective.textContent = g ? tr("mesh_effective", { label: meshCaseLabel(g.effective, nameOf) }) : "";
    upload.textContent = g ? meshUploadLine(g.upload) : "";
    const coord = g?.coordinator === true;
    declare.textContent = tr(coord ? "btn_mesh_undeclare" : "btn_mesh_declare");
    isCoord.textContent = coord ? tr("mesh_is_coordinator") : "";
    cmdBox.hidden = !coord; caseCmd.hidden = !coord;
    // 같은 이름으로 흉내 내기 막기: 알려진 모든 서버(목록·연결·후보·이 PC 자신)와 정규화한 이름을 견주고, 목록에 없는 총괄도 표시한다
    const norm = (x: string) => displayName(x).normalize("NFKC").trim().toLowerCase();
    const known = new Map<string, string>();
    for (const s of mm.servers) known.set(s.spaceId, s.spaceName);
    for (const l of mm.links) if (!known.has(l.spaceId)) known.set(l.spaceId, l.spaceName);
    for (const c of mm.candidates ?? []) if (!known.has(c.origin)) known.set(c.origin, c.spaceName);
    const selfName = ctx.conn()?.server?.spaceName;
    const lookalike = (id: string, name: string) => !mm.servers.some((s) => s.spaceId === id)
      || [...known].some(([k, n]) => k !== id && norm(n) === norm(name))
      || (id !== mm.self && (norm(name) === norm(tr("mesh_self")) || (!!selfName && norm(name) === norm(selfName))));
    const others = g?.coordinators ?? [];
    coords.replaceChildren(...(others.length ? others.map((id) => {
      const name = nameOf(id);
      // 이름은 그 서버가 정한 글자라 흉내 낼 수 있다 — 후보와 같은 방식의 지문을 함께 보이고, 같은 이름이 또 있으면 표시한다(보안 검토)
      const fp = tr("mesh_fp", { fp: id.slice(0, 16) });
      const dup = lookalike(id, name);
      const li = row("mesh-coord", sp("mg-name", displayName(name)), sp("mg-meta", fp), ...(dup ? [sp("mg-flag", tr("fr_mesh_name_dup"))] : []));
      const confirm = (base: string) => `${base}\n\n${fp}${dup ? `\n\n${tr("fr_mesh_name_dup")}` : ""}`;
      if (g?.accepted === id) {
        li.querySelector(".mg-text")!.append(sp("mg-meta online", tr("mesh_accepted")));
        li.append(act("btn_mesh_unaccept", true, async (b) => { if (await ask(confirm(meshUnacceptConfirm(name)), tr("btn_mesh_unaccept"), true)) void run(b, () => window.admin.connMeshAccept(null)); }));
      } else li.append(act("btn_mesh_accept", false, async (b) => { if (await ask(confirm(meshAcceptConfirm(name)), tr("btn_mesh_accept"))) void run(b, () => window.admin.connMeshAccept(id)); }));
      return li;
    }) : [el("li", "mg-empty", tr("mesh_no_coordinators"))]));
    targets();
    const lines = [
      ...(g?.blocked ?? []).map((id) => tr("mesh_effect_blocked", { name: nameOf(id) })),
      ...(g?.unshared ?? []).map((u) => tr("mesh_effect_unshared", { name: nameOf(u.origin), ch: chName(u.origin, u.ch) || u.ch })),
      ...(g?.noWrite ?? []).map((r) => tr("mesh_effect_nowrite", { name: r.hubUser ? `${nameOf(r.entry)} / ${r.hubUser}` : nameOf(r.entry) })),
    ];
    effects.replaceChildren(...(lines.length ? lines.map((t) => el("li", "mg-row", t)) : [el("li", "mg-empty", tr("mesh_no_effects"))]));
  }

  return { root, update: () => {
    const s = ctx.conn();
    for (const [e, key] of keyed) e.textContent = tr(key);
    for (const f of [fLabel, fHost, fDays, fVLabel, fMain, fTarget, fUser]) f.t.textContent = tr(f.key);
    joinCode.placeholder = tr("mesh_join_ph"); vInput.placeholder = tr("mesh_verify_ph");
    invOut.hint.textContent = tr("conn_invite_code_hint"); invOut.copy.textContent = tr("btn_copy");
    vOut.hint.textContent = tr("mesh_verify_code_hint"); vOut.copy.textContent = tr("btn_copy");
    if (!s || !s.mesh) {
      unavailable.textContent = !s ? connUnsupportedMessage() : tr("mesh_no_server");
      unavailable.hidden = false; body.hidden = true; return;
    }
    unavailable.hidden = true; body.hidden = false;
    m = s.mesh;
    const sig = JSON.stringify([getLang(), s.mesh, s.comms, pendingShared]);
    if (sig !== drawn) { drawn = sig; draw(); }
  } };
}
