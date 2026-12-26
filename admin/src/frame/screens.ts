// 칸에 들어가는 화면. 칸마다 따로 만든다 — 같은 화면을 두 칸에 띄워도 섞이지 않는다.
// 채팅·Wiki·관리·휴지통은 각자 파일에 있고, 설정 화면과 Hub 안내만 여기서 만든다.
import { PICKER } from "../messages.js";
import { getLang, tr } from "../renderer/lang.js";
import type { Lang } from "../i18n.js";
import { createChatScreen } from "./chatScreen.js";
import { createTrashScreen } from "./trashScreen.js";
import { createManageScreen } from "./manageScreen.js";
import { createWikiScreen } from "./wikiScreen.js";
import { el, setText } from "./dom.js";
import { confirmDialog } from "./menu.js";
import { canSetBars, FEATURE_BARS, SIDE_CONTENTS, splitSide, type Bars, type FeatureBar, type PaneState, type ScreenId, type SideContent } from "./model.js";
import type { SideId } from "./layout.js";
import type { ConnStatus, Snapshot, WakeSettings } from "../types.js";

export interface HubData { state: "loading" | "on" | "off" | "error"; detail: string; snapshot: Snapshot | null; conn: ConnStatus | null }

export interface ScreenContext {
  hub(): HubData;
  bars(): Bars;
  /** 창이 좁아서 자동으로 숨긴 사이드 바인가. */
  autoHidden(side: SideId): boolean;
  setBars(patch: Partial<Bars>): void;
  resetLayout(): void;
  setLanguage(lang: Lang): Promise<string | null>;
  /** Hub 상태를 지금 다시 읽는다(설정을 바꾼 뒤 바로 보이게). */
  refresh(): Promise<void>;
}

export interface Screen { root: HTMLElement; update(pane: PaneState): void }

function notice(): { root: HTMLElement; strong: HTMLElement; text: HTMLElement; button: HTMLButtonElement; msg: HTMLElement } {
  const root = el("div", "screen");
  const box = el("div", "notice");
  const strong = el("p", "strong");
  const text = el("p");
  const button = el("button", "btn");
  button.type = "button";
  const msg = el("p", "err");
  msg.setAttribute("role", "status");
  box.append(strong, text, button, msg);
  root.append(box);
  return { root, strong, text, button, msg };
}

/** 체크 상자를 막고, 막힌 이유를 옆에 적는다. */
function lock(check: HTMLInputElement, why: HTMLElement, locked: boolean): void {
  check.disabled = locked;
  why.hidden = !locked;
  why.textContent = tr("fr_set_locked");
  check.parentElement!.title = locked ? why.textContent : "";
}

/** 사이드 바 한 칸에 넣을 내용 셋의 체크 상자. 마지막 기능 버튼 자리는 끌 수 없게 흐리다. */
function partsChecks(prefix: string) {
  const box = el("div", "checks");
  const items = SIDE_CONTENTS.map((c) => {
    const l = el("label");
    const check = el("input");
    check.type = "checkbox";
    check.dataset.key = `${prefix}-${c}`;
    const text = el("span");
    const why = el("span", "why");
    l.append(check, text, why);
    box.append(l);
    return { c, check, text, why };
  });
  return {
    box,
    checks: items.map((i) => i.check),
    chosen: () => items.filter((i) => i.check.checked).map((i) => i.c),
    update: (parts: SideContent[], allowed: (rest: SideContent[]) => boolean) => {
      for (const i of items) {
        i.text.textContent = tr(`fr_content_${i.c}`);
        i.check.checked = parts.includes(i.c);
        lock(i.check, i.why, i.check.checked && !allowed(parts.filter((c) => c !== i.c)));
      }
    },
  };
}

function settingsScreen(ctx: ScreenContext): Screen {
  const root = el("div", "screen");
  const form = el("div", "settings");
  root.append(form);

  const langLabel = el("label");
  const langText = el("span");
  const lang = el("select");
  for (const l of ["ko", "en"] as const) lang.append(new Option(PICKER[l], l));
  langLabel.append(langText, lang);
  const langMsg = el("p");
  langMsg.setAttribute("role", "status");
  lang.addEventListener("change", async () => {
    const error = await ctx.setLanguage(lang.value === "ko" ? "ko" : "en");
    langMsg.textContent = error ?? tr("lang_changed_notice");
    langMsg.className = error ? "err" : "";
  });

  // 채팅에 보일 내 이름(채팅 2단계): 쓰는 중에는 자동 갱신으로 덮지 않는다
  const nameLabel = el("label");
  const nameText = el("span");
  const name = el("input", "text");
  name.type = "text";
  name.maxLength = 64;
  const nameSave = el("button", "btn");
  nameSave.type = "button";
  nameLabel.append(nameText, name, nameSave);
  const nameHint = el("p");
  const nameMsg = el("p");
  nameMsg.setAttribute("role", "status");
  let nameDirty = false;
  name.addEventListener("input", () => { nameDirty = true; nameMsg.textContent = ""; });
  const saveName = async () => {
    const r = await window.admin.setConfig({ humanName: name.value.trim() });
    nameMsg.className = r.ok ? "" : "err";
    nameMsg.textContent = r.ok ? tr("fr_set_saved") : r.error;
    if (r.ok) nameDirty = false;
  };
  nameSave.addEventListener("click", () => void saveName());
  name.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) void saveName(); });

  // 깨우기(채팅 5-2): Claude Code 세션에 긴급 글을 소켓으로 바로 알린다. 기본 꺼짐, 계정·서버마다 켠다. 전체 스위치로 한 번에 끈다.
  const wakeBox = el("fieldset", "wake");
  const wakeLegend = el("legend");
  const wakeHint = el("p");
  const wakeAllowLabel = el("label");
  const wakeAllow = el("input");
  wakeAllow.type = "checkbox";
  const wakeAllowText = el("span");
  wakeAllowLabel.append(wakeAllow, wakeAllowText);
  const wakeAccTitle = el("p", "sub");
  const wakeAcc = el("div", "checks");
  const wakeSrvTitle = el("p", "sub");
  const wakeSrv = el("div", "checks");
  const wakeMsg = el("p");
  wakeMsg.setAttribute("role", "status");
  wakeBox.append(wakeLegend, wakeHint, wakeAllowLabel, wakeAccTitle, wakeAcc, wakeSrvTitle, wakeSrv, wakeMsg);
  // 저장 중인 값을 먼저 기준으로 쓴다 — 빠르게 여러 개를 누르면 새로고침 전의 옛 값으로 앞 선택을 덮어쓰지 않게
  let wakePending: WakeSettings | null = null;
  let wakeSaving = 0;
  const wakeNow = (): WakeSettings => wakePending ?? ctx.hub().snapshot?.config.wake ?? { allowed: true, accounts: [], servers: [] };
  const saveWake = async (next: WakeSettings) => {
    wakePending = next;
    wakeSaving++;
    const r = await window.admin.setConfig({ wake: next });
    wakeMsg.className = r.ok ? "" : "err";
    wakeMsg.textContent = r.ok ? "" : r.error;
    if (r.ok) await ctx.refresh();
    if (--wakeSaving === 0) wakePending = null; // 마지막 저장까지 끝나면 Hub 값으로
  };
  wakeAllow.addEventListener("change", () => void saveWake({ ...wakeNow(), allowed: wakeAllow.checked }));
  let wakeKey = "";
  const wakeList = (box: HTMLElement, items: { id: string; name: string }[], on: string[], field: "accounts" | "servers") => {
    box.replaceChildren(...items.map((it) => {
      const l = el("label");
      const c = el("input");
      c.type = "checkbox";
      c.checked = on.includes(it.id);
      c.addEventListener("change", () => {
        const cur = wakeNow();
        const set = new Set(cur[field]);
        if (c.checked) set.add(it.id); else set.delete(it.id);
        void saveWake({ ...cur, [field]: [...set] });
      });
      l.append(c, el("span", undefined, it.name));
      return l;
    }));
  };

  const heading = el("h2");
  const hint = el("p");
  // 기능 전환 버튼의 자리(H5). 버튼이 어디에도 없게 되는 선택은 끌 수 없게 흐리게 둔다(H6)
  const placeLabel = el("label");
  const placeText = el("span");
  const place = el("select");
  place.dataset.key = "feature-bar";
  for (const v of FEATURE_BARS) place.append(new Option("", v));
  placeLabel.append(placeText, place);
  const placeHint = el("p");
  place.addEventListener("change", () => ctx.setBars({ featureBar: place.value as FeatureBar }));
  const sides = (["side1", "side2"] as const).map((id) => {
    const box = el("fieldset");
    const legend = el("legend");
    const showLabel = el("label");
    const show = el("input");
    show.type = "checkbox";
    const showText = el("span");
    const showWhy = el("span", "why");
    showLabel.append(show, showText, showWhy);
    const contentText = el("p", "sub");
    const upper = partsChecks(id);
    const splitLabel = el("label");
    const split = el("input");
    split.type = "checkbox";
    split.dataset.key = `${id}-split`;
    const splitText = el("span");
    const splitWhy = el("span", "why");
    splitLabel.append(split, splitText, splitWhy);
    const lowerText = el("p", "sub");
    const lower = partsChecks(`${id}-lower`);
    const auto = el("p");
    box.append(legend, showLabel, contentText, upper.box, splitLabel, lowerText, lower.box, auto);
    const save = () => {
      const s = ctx.bars()[id];
      ctx.setBars({ [id]: { ...s, show: show.checked, parts: upper.chosen(), split: { ...s.split, parts: lower.chosen() } } });
    };
    for (const e of [show, ...upper.checks, ...lower.checks]) e.addEventListener("change", save);
    split.addEventListener("change", () => ctx.setBars({ [id]: splitSide(ctx.bars(), id, split.checked) }));
    return { box, update: () => {
      const s = ctx.bars()[id];
      legend.textContent = tr(id === "side1" ? "fr_side1" : "fr_side2");
      showText.textContent = tr("fr_set_show");
      contentText.textContent = tr("fr_set_content");
      show.checked = s.show;
      const allowed = (next: Partial<typeof s>) => canSetBars(ctx.bars(), { [id]: { ...s, ...next } });
      lock(show, showWhy, s.show && !allowed({ show: false }));
      splitText.textContent = tr("fr_set_split");
      split.checked = s.split.on;
      lock(split, splitWhy, s.split.on && !canSetBars(ctx.bars(), { [id]: splitSide(ctx.bars(), id, false) }));
      lowerText.textContent = tr("fr_set_lower");
      lowerText.hidden = lower.box.hidden = !s.split.on;
      upper.update(s.parts, (rest) => allowed({ parts: rest }));
      lower.update(s.split.parts, (rest) => allowed({ split: { ...s.split, parts: rest } }));
      auto.textContent = ctx.autoHidden(id) ? tr("fr_set_auto_hidden") : "";
    } };
  });
  const toggles = ([["sideTops", "fr_set_side_tops"], ["bottom", "fr_set_bottom"]] as const).map(([key, text]) => {
    const l = el("label");
    const c = el("input");
    c.type = "checkbox";
    const t = el("span");
    const why = el("span", "why");
    l.append(c, t, why);
    c.addEventListener("change", () => ctx.setBars({ [key]: c.checked }));
    return { l, update: () => {
      t.textContent = tr(text);
      c.checked = ctx.bars()[key];
      lock(c, why, c.checked && !canSetBars(ctx.bars(), { [key]: false }));
    } };
  });
  const reset = el("button", "btn");
  reset.type = "button";
  reset.addEventListener("click", async () => {
    if (await confirmDialog({ title: tr("fr_set_reset"), lines: [tr("fr_set_reset_confirm")], ok: tr("fr_set_reset"), cancel: tr("fr_cancel") })) ctx.resetLayout();
  });

  form.append(langLabel, langMsg, nameLabel, nameHint, nameMsg, heading, hint, placeLabel, placeHint, ...sides.map((s) => s.box), ...toggles.map((t) => t.l), reset, wakeBox);
  return { root, update: () => {
    langText.textContent = tr("settings_language");
    lang.value = getLang();
    nameText.textContent = tr("fr_set_human_name");
    nameSave.textContent = tr("fr_set_save");
    nameHint.textContent = tr("fr_set_human_name_hint");
    if (!nameDirty && document.activeElement !== name) name.value = ctx.hub().snapshot?.config.humanName ?? "";
    const snap = ctx.hub().snapshot;
    const w = wakeNow();
    wakeBox.hidden = !snap?.config.wake; // 구버전 Hub
    wakeLegend.textContent = tr("fr_wake_title");
    wakeHint.textContent = tr("fr_wake_hint");
    wakeAllowText.textContent = tr("fr_wake_allowed");
    wakeAllow.checked = w.allowed;
    wakeAccTitle.textContent = tr("fr_wake_accounts");
    wakeSrvTitle.textContent = tr("fr_wake_servers");
    wakeAcc.classList.toggle("off", !w.allowed);
    wakeSrv.classList.toggle("off", !w.allowed);
    const accounts = (snap?.accounts ?? []).map((a) => ({ id: a.uuid, name: a.name }));
    const servers = [{ id: "lobby", name: tr("fr_lobby") }, ...(snap?.servers ?? []).map((s) => ({ id: s.id, name: s.name }))];
    const key = JSON.stringify([accounts, servers, w, getLang()]);
    if (key !== wakeKey) { wakeKey = key; wakeList(wakeAcc, accounts, w.accounts, "accounts"); wakeList(wakeSrv, servers, w.servers, "servers"); }
    heading.textContent = tr("fr_set_layout");
    hint.textContent = tr("fr_set_layout_hint");
    for (const s of [...sides, ...toggles]) s.update();
    placeText.textContent = tr("fr_set_feature_bar");
    place.value = ctx.bars().featureBar;
    FEATURE_BARS.forEach((v, i) => {
      setText(place.options[i], tr(`fr_feature_bar_${v}`));
      place.options[i].disabled = !canSetBars(ctx.bars(), { featureBar: v });
    });
    placeHint.textContent = tr("fr_set_feature_hint");
    reset.textContent = tr("fr_set_reset");
  } };
}

export function createScreen(id: ScreenId, ctx: ScreenContext): Screen {
  switch (id) {
    case "chat":
      return createChatScreen(ctx);
    case "wiki":
      return createWikiScreen(ctx);
    case "trash":
      return createTrashScreen(ctx);
    case "manage":
      return createManageScreen(ctx);
    case "settings":
      return settingsScreen(ctx);
  }
}

/** Hub가 꺼졌거나 읽지 못할 때 칸에 보이는 안내(설정 화면은 그대로 쓸 수 있다). */
export function createHubNotice(ctx: ScreenContext, retry: () => Promise<void>): Screen {
  const n = notice();
  let busy = false;
  n.button.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    n.button.disabled = true;
    n.msg.textContent = tr("hub_starting");
    const r = await window.admin.startHub();
    if (r.ok) await retry(); // 화면이 바뀔 때까지 "시작하는 중"을 둔다
    n.msg.textContent = r.ok ? "" : r.error;
    n.button.disabled = false;
    busy = false;
  });
  return { root: n.root, update: () => {
    const h = ctx.hub();
    n.strong.textContent = h.state === "off" ? tr("hubdown_title") : tr("fr_hub_error");
    n.text.textContent = h.state === "off" ? "" : h.detail; // 꺼짐은 제목과 같은 말이라 한 번만
    n.text.hidden = h.state === "off";
    n.button.textContent = tr("btn_hub_start");
    n.button.hidden = h.state !== "off";
  } };
}
