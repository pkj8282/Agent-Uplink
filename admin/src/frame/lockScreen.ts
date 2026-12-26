// 관리 잠금의 화면: 잠금 화면, 다시 인증 창, 관리 화면의 "잠금" 칸(start.md "인증 설정 UI" 순서), UAC 안내.
// 확인은 Hub가 한다 — 여기서는 입력을 받아 main에 넘기고 결과만 보인다. 글자는 textContent로만 넣는다.
import { getLang, tr } from "../renderer/lang.js";
import type { IpcResult, LockEnrollment, LockMethod, LockView } from "../types.js";
import { el } from "./dom.js";
import { confirmDialog, toast } from "./menu.js";

/** undefined = 아직 모름, null = 잠금을 모르는 옛 Hub. */
let view: LockView | null | undefined;
let afterUnlock: () => void = () => {};
const watchers = new Set<() => void>();
let uacShown = false;

const uacLines = (v: LockView): string[] => [
  ...(v.uac.uacOff ? [tr("lk_uac_off")] : []),
  ...(v.uac.noPrompt ? [tr("lk_uac_noprompt")] : []),
  ...(v.uac.noSecureDesktop ? [tr("lk_uac_nodesktop")] : []),
  ...(v.uac.autoLogon ? [tr("lk_autologon")] : []),
];

const notice = (title: string, lines: string[]) => confirmDialog({ title, lines, ok: tr("lk_close"), overLock: true });

let asked = 0;
let latest: Promise<void> = Promise.resolve();
let hubOff = false;
export function refreshLock(): Promise<void> {
  return (latest = askState(++asked));
}
async function askState(mine: number): Promise<void> {
  const r = await window.admin.lockState();
  if (r.ok && r.data.recovered) void notice(tr("fr_mg_lock"), [tr("lk_recovered")]); // 한 번만 오는 알림이라 늦은 답이어도 보인다
  if (mine !== asked) return latest; // 더 새로운 물음이 있다 — 늦은 답으로 화면을 되돌리지 않는다
  hubOff = !r.ok && r.hubDown;
  if (r.ok) view = r.data;
  else if (r.code === "old_hub_no_op") view = null;
  else { applyGate(); return; } // Hub 꺼짐 등 — 마지막 상태를 둔다
  applyGate();
  for (const w of watchers) w();
  if (!view) return;
  const weak = uacLines(view);
  if (!uacShown && weak.length) { uacShown = true; void notice(tr("lk_uac_warn"), weak); }
}

// ───── 확인 입력(잠금 화면·다시 인증이 같이 쓴다) ─────
function proofForm(method: LockMethod | null, submit: (code: string) => Promise<IpcResult<void>>, done: () => void, cancel?: HTMLButtonElement): { root: HTMLElement; focus: () => void } {
  const root = el("form", "lock-form");
  const input = el("input", "lock-code");
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  input.maxLength = 6;
  input.placeholder = "000000";
  input.setAttribute("aria-label", tr("lk_code"));
  const ok = el("button", "btn primary", tr(method === "hello" ? "lk_hello_ok" : "lk_ok"));
  ok.type = "submit";
  const msg = el("p", "mg-msg err");
  msg.setAttribute("role", "status");
  if (method === "otp") root.append(el("p", "mg-hint", tr("lk_code")), input);
  if (cancel) { const row = el("div", "confirm-actions"); row.append(cancel, ok); root.append(row, msg); }
  else root.append(ok, msg);
  let timer = 0;
  const countdown = (until: number) => {
    window.clearInterval(timer);
    const tick = () => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      ok.disabled = seconds > 0;
      msg.textContent = seconds > 0 ? tr("lk_wait", { seconds }) : "";
      if (seconds <= 0) window.clearInterval(timer);
    };
    timer = window.setInterval(tick, 500);
    tick();
  };
  root.addEventListener("submit", async (e) => {
    e.preventDefault();
    ok.disabled = true;
    msg.textContent = "";
    const r = await submit(input.value.trim());
    ok.disabled = false;
    input.value = "";
    if (r.ok) { window.clearInterval(timer); done(); return; }
    if (r.retryAt) countdown(r.retryAt);
    else msg.textContent = r.error;
    input.focus();
  });
  return { root, focus: () => (method === "otp" ? input : ok).focus() };
}

// ───── 잠금 화면 ─────
let gate: HTMLDialogElement | null = null;
let gateDrawn = "";
let hubStart: HTMLButtonElement | null = null;

const isLocked = () => !!view?.method && !view.unlocked;

function applyGate(): void {
  if (!isLocked()) {
    if (gate) { const g = gate; gate = null; gateDrawn = ""; g.close(); g.remove(); }
    delete document.body.dataset.locked;
    return;
  }
  const v = view!;
  document.body.dataset.locked = "";
  const sig = JSON.stringify([getLang(), v.method, v.broken]);
  if (hubStart) hubStart.hidden = !hubOff;
  if (gate && gate.open && gateDrawn === sig) return;
  // 열려 있던 다른 창(확인·다시 인증)은 닫는다
  for (const d of document.querySelectorAll<HTMLDialogElement>("dialog.confirm")) d.dispatchEvent(new Event("cancel", { cancelable: true }));
  gate?.remove();
  const d = el("dialog", "lock-gate");
  d.append(el("h2", "confirm-title", tr("lk_title_lock")), el("p", "confirm-line", tr(v.broken ? "lk_broken" : "lk_lock_text")));
  const form = v.broken ? null : proofForm(v.method, (code) => window.admin.lockUnlock(code), () => { void refreshLock().then(afterUnlock); });
  if (form) d.append(form.root);
  const recover = el("button", "lock-link", tr("lk_recover"));
  recover.type = "button";
  recover.addEventListener("click", () => void recoverLock());
  // 잠금 화면이 틀의 "Hub 시작" 안내를 가리므로 여기에도 둔다
  const start = el("button", "btn", tr("btn_hub_start"));
  start.type = "button";
  start.hidden = !hubOff;
  const startMsg = el("p", "mg-msg err");
  startMsg.setAttribute("role", "status");
  start.addEventListener("click", async () => {
    start.disabled = true;
    startMsg.textContent = tr("hub_starting");
    const r = await window.admin.startHub();
    if (r.ok) await refreshLock(); // 화면이 바뀔 때까지 "시작하는 중"을 둔다
    startMsg.textContent = r.ok ? "" : r.error;
    start.disabled = false;
  });
  hubStart = start;
  d.append(start, startMsg, recover);
  d.addEventListener("cancel", (e) => e.preventDefault());
  d.addEventListener("close", () => { if (gate === d && isLocked()) { gateDrawn = ""; queueMicrotask(applyGate); } });
  gate = d;
  gateDrawn = sig;
  document.body.append(d);
  d.showModal();
  form?.focus();
}

async function recoverLock(): Promise<void> {
  if (!await confirmDialog({ title: tr("lk_recover"), lines: [tr("lk_recover_confirm")], ok: tr("lk_recover"), cancel: tr("lk_cancel"), danger: true, overLock: true })) return;
  const r = await window.admin.lockRecover();
  if (!r.ok) { void notice(tr("fr_mg_lock"), [r.error]); return; }
  await refreshLock();
  afterUnlock();
  void notice(tr("fr_mg_lock"), [tr("lk_recovered")]);
}

// ───── 다시 인증 ─────
function askAgain(): void {
  if (isLocked()) { void window.admin.lockReauthDone(false); return; } // 잠금 화면 위에 열지 않는다
  const d = el("dialog", "confirm");
  d.append(el("h2", "confirm-title", tr("lk_title_reauth")), el("p", "confirm-line", tr("lk_reauth_text")));
  let answered = false;
  const finish = (ok: boolean) => {
    if (answered) return;
    answered = true;
    d.close();
    d.remove();
    void window.admin.lockReauthDone(ok);
  };
  const cancel = el("button", "btn", tr("lk_cancel"));
  cancel.type = "button";
  cancel.addEventListener("click", () => finish(false));
  const form = proofForm(view?.method ?? null, (code) => window.admin.lockReauth(code), () => finish(true), cancel);
  d.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
  d.append(form.root);
  document.body.append(d);
  d.showModal();
  form.focus();
}

/** QR 그림. 테마와 상관없이 흰 바탕·검정, 여백 4칸, 한 칸 3px. */
function qrSvg(rows: string[]): SVGSVGElement {
  const SVG = "http://www.w3.org/2000/svg";
  const size = rows.length + 8;
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("class", "lock-qr");
  s.setAttribute("viewBox", `-4 -4 ${size} ${size}`);
  s.style.width = s.style.height = `${size * 3}px`; // 아이콘용 공통 svg 크기(16px)보다 앞선다
  s.setAttribute("shape-rendering", "crispEdges");
  s.setAttribute("role", "img");
  s.setAttribute("aria-label", tr("lk_enroll_qr"));
  const bg = document.createElementNS(SVG, "path");
  bg.setAttribute("d", `M-4 -4h${size}v${size}h-${size}z`);
  bg.setAttribute("fill", "#fff");
  const dots = document.createElementNS(SVG, "path");
  dots.setAttribute("d", rows.flatMap((row, y) => [...row].map((c, x) => (c === "1" ? `M${x} ${y}h1v1h-1z` : ""))).join(""));
  dots.setAttribute("fill", "#000");
  s.append(bg, dots);
  return s;
}

/** 새 OTP 비밀을 QR과 설정 키로 한 번 보여 주고 코드를 받는다. 취소면 null. */
function enrollDialog({ secret, qr }: LockEnrollment): Promise<string | null> {
  if (isLocked()) return Promise.resolve(null); // 비밀(QR)을 잠금 화면 위에 띄우지 않는다
  return new Promise((resolve) => {
    const d = el("dialog", "confirm lock-enroll");
    const form = el("form", "lock-form");
    const picture = qrSvg(qr);
    const key = el("p", "lock-secret", secret.match(/.{1,4}/g)!.join(" "));
    const input = el("input", "lock-code");
    input.type = "text"; input.inputMode = "numeric"; input.autocomplete = "off"; input.maxLength = 6; input.placeholder = "000000";
    input.setAttribute("aria-label", tr("lk_code"));
    const row = el("div", "confirm-actions");
    const cancel = el("button", "btn", tr("lk_cancel"));
    cancel.type = "button";
    const ok = el("button", "btn primary", tr("lk_ok"));
    ok.type = "submit";
    row.append(cancel, ok);
    const side = el("div", "lock-enroll-side");
    side.append(el("p", "mg-hint", tr("lk_enroll_key")), key, input);
    const body = el("div", "lock-enroll-body");
    body.append(picture, side);
    form.append(body, row);
    d.append(el("h2", "confirm-title", tr("lk_otp_title")), el("p", "confirm-line", tr("lk_enroll_text")), form);
    let done = false;
    const finish = (v: string | null) => { if (done) return; done = true; key.textContent = ""; picture.remove(); d.close(); d.remove(); resolve(v); };
    form.addEventListener("submit", (e) => { e.preventDefault(); if (/^\d{6}$/.test(input.value.trim())) finish(input.value.trim()); else input.focus(); });
    cancel.addEventListener("click", () => finish(null));
    d.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
    document.body.append(d);
    d.showModal();
    input.focus();
  });
}

// ───── 관리 화면의 "잠금" 칸 ─────
export function createLockTab(): { root: HTMLElement; update(): void } {
  const root = el("div", "mg-lock");
  const warn = el("div", "lock-warn");
  warn.setAttribute("role", "alert");
  const unsupported = el("p", "mg-hint");
  const msg = el("p", "mg-msg err");
  msg.setAttribute("role", "status");
  const section = (method: LockMethod) => {
    const box = el("section");
    const h = el("h3");
    const desc = el("p", "mg-hint");
    const b = el("button", "btn");
    b.type = "button";
    b.addEventListener("click", () => void toggle(method, b));
    box.append(h, desc, b);
    return { method, box, h, desc, b };
  };
  const sections = [section("hello"), section("otp")];
  const limits = el("p", "mg-hint");
  const recover = el("button", "lock-link");
  recover.type = "button";
  recover.addEventListener("click", () => void recoverLock());
  root.append(warn, unsupported, ...sections.map((s) => s.box), limits, recover, msg);

  async function toggle(method: LockMethod, button: HTMLButtonElement): Promise<void> {
    msg.textContent = "";
    button.disabled = true;
    let error = "";
    try {
      let r: IpcResult<void>;
      if (view?.method === method) {
        if (!await confirmDialog({ title: tr("lk_stop"), lines: [tr("lk_limits")], ok: tr("lk_stop"), cancel: tr("lk_cancel"), danger: true })) return;
        r = await window.admin.lockDisable();
      } else if (method === "otp") {
        const made = await window.admin.lockEnrollStart();
        if (!made.ok) { error = made.error; return; }
        const code = await enrollDialog(made.data);
        if (code === null) return;
        r = await window.admin.lockEnable({ method, secret: made.data.secret, code });
      } else {
        r = await window.admin.lockEnable({ method });
      }
      if (!r.ok) error = r.error;
      else toast(tr("form_saved"));
    } finally {
      button.disabled = false;
      await refreshLock();
      msg.textContent = error; // 새로 고침 뒤에 — 이 작업이 잠금 상태를 바꿨어도 그 오류는 보인다
    }
  }

  let shownState = "";
  function update(): void {
    const v = view;
    // 잠금 상태가 바뀌었으면(해제·복구·켜기 등) 그 전의 오류 문구는 지난 일이다
    const state = JSON.stringify([v?.method, v?.unlocked, v?.broken]);
    if (state !== shownState) { shownState = state; msg.textContent = ""; }
    unsupported.textContent = v === null ? tr("lk_unsupported") : "";
    unsupported.hidden = v !== null;
    const weak = v ? uacLines(v) : [];
    warn.hidden = weak.length === 0;
    warn.replaceChildren(el("strong", undefined, tr("lk_uac_warn")), ...weak.map((l) => el("p", undefined, l)));
    for (const s of sections) {
      s.box.hidden = !v;
      s.h.textContent = tr(s.method === "hello" ? "lk_hello_title" : "lk_otp_title");
      s.desc.textContent = tr(s.method === "hello" ? "lk_hello_desc" : "lk_otp_desc");
      s.b.textContent = tr(v?.method === s.method ? "lk_stop" : "lk_use");
    }
    limits.textContent = tr("lk_limits");
    recover.textContent = tr("lk_recover");
    recover.hidden = !v?.method;
  }
  watchers.add(update);
  void refreshLock();
  return { root, update };
}

/** 틀이 시작할 때 한 번: 잠금 상태를 보고, main의 알림(잠김·다시 인증)을 받는다. */
export async function startLock(unlocked: () => void): Promise<void> {
  afterUnlock = unlocked;
  window.admin.onLock((event) => {
    if (event === "reauth") { askAgain(); return; }
    // Hub의 답을 기다리지 않고 먼저 가린다(Hub가 멈췄거나 끝났을 수 있다)
    if (view?.method) { view = { ...view, unlocked: false }; applyGate(); }
    void refreshLock();
  });
  window.setInterval(() => void refreshLock(), 5000);
  await refreshLock();
}
