// 잠금 칸·다시 인증 창. Electron 창 없이, 흉내 낸 DOM 위에서 진짜 화면 코드를 돌린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setLang } from "../renderer/lang.js";
import { adminMsg } from "../messages.js";
import { createLockTab, refreshLock, startLock } from "./lockScreen.js";
import { runDelete } from "./deleteFlow.js";
import { createManageScreen } from "./manageScreen.js";
import { createTrashScreen } from "./trashScreen.js";
import { confirmDialog } from "./menu.js";
import { createHubNotice, type ScreenContext } from "./screens.js";
import { Element, Node } from "../../../hub/testDom.js";

const body = new Element("body");
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
let state = { method: null as "hello" | "otp" | null, broken: false, unlocked: false };
let answers: Record<string, (...args: any[]) => unknown> = {};
let calls: string[] = [];
let onLock: (event: string) => void = () => {};
const uac = { uacOff: false, noPrompt: false, noSecureDesktop: false, autoLogon: false };

Object.assign(globalThis, {
  document: { body, activeElement: null, hidden: false, createElement: (tag: string) => new Element(tag), createTextNode: (s: string) => new Node(s), querySelectorAll: () => [] },
  Option: class extends Element { constructor(text: string, value: string) { super("option"); this.data = text; this.value = value; } },
  window: {
    setInterval: () => 0,
    clearInterval: () => {},
    admin: new Proxy({}, { get: (_t, name: string) => {
      if (name === "onLock") return (cb: typeof onLock) => { onLock = cb; };
      return async (...args: unknown[]) => {
        calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
        if (answers[name]) return answers[name]!(...args);
        return { ok: true, data: name === "lockState" ? { ...state, recovered: false, uac } : {} };
      };
    } }),
  },
});

function reset(): void {
  setLang("ko");
  body.replaceChildren();
  state = { method: null, broken: false, unlocked: false };
  answers = {};
  calls = [];
}
const withClass = (at: Element, name: string) => at.all((e) => e.className.split(" ").includes(name));
const buttons = (at: Element) => at.all((e) => e.tagName === "button");

async function tab() {
  const t = createLockTab();
  await settle();
  const root = t.root as unknown as Element;
  const msg = () => withClass(root, "mg-msg")[0]!.textContent;
  const use = async (i: number) => { buttons(root)[i]!.fire("click"); await settle(); };
  return { msg, use };
}

test("잠금 칸의 오류는 잠금 상태가 그대로면 남고, 바뀌면 지워진다", async () => {
  reset();
  answers.lockEnable = () => ({ ok: false, error: "관리자 단계 실패" });
  const t = await tab();
  await t.use(0); // Windows 방법 켜기
  await refreshLock();
  assert.equal(t.msg(), "관리자 단계 실패");
  state = { method: "otp", broken: false, unlocked: true };
  await refreshLock();
  assert.equal(t.msg(), "");
});

test("실패한 그 작업이 잠금 상태를 바꿨어도 그 오류는 보인다", async () => {
  reset();
  answers.lockEnable = () => { state = { method: "hello", broken: false, unlocked: true }; return { ok: false, error: "해제 실패" }; };
  const t = await tab();
  await refreshLock();
  await t.use(0);
  assert.equal(t.msg(), "해제 실패");
});

test("다시 인증 창: 취소와 확인이 한 줄(.confirm-actions)에 있고, 취소하면 false를 알린다", async () => {
  reset();
  state = { method: "otp", broken: false, unlocked: true };
  await startLock(() => {});
  onLock("reauth");
  const d = body.all((e) => e.tagName === "dialog")[0]!;
  const rows = withClass(d, "confirm-actions");
  assert.equal(rows.length, 1);
  const [cancel, ok] = buttons(rows[0]!);
  assert.equal(buttons(d).length, 2);
  assert.equal(cancel!.textContent, adminMsg("ko", "lk_cancel"));
  assert.equal(ok!.type, "submit");
  cancel!.fire("click");
  await settle();
  assert.ok(calls.includes("lockReauthDone(false)"));
});

test("저장이 잠금 때문에 안 됐으면 '잠겨서 저장하지 않았습니다'를 ko/en으로 보인다", async () => {
  for (const lang of ["ko", "en"] as const) {
    reset();
    setLang(lang);
    answers.setConfig = () => ({ ok: false, code: "locked", error: "다른 문구", hubDown: false });
    const screen = createManageScreen({ hub: () => ({ state: "on", detail: "", snapshot: { config: { maxChannelsPerServer: 3, inboxMaxBatch: 3 }, accounts: [], dms: [], findings: [] }, conn: null }), refresh: async () => {} } as any);
    const root = screen.root as unknown as Element;
    screen.update({ id: 1, screen: "manage", chat: null } as any);
    withClass(root, "mg-tab")[1]!.fire("click"); // 제한·권한
    await settle();
    const form = root.all((e) => e.tagName === "form")[0]!;
    const inputs = form.all((e) => e.tagName === "input");
    inputs[0]!.value = "3";
    inputs[1]!.value = "3";
    form.fire("submit");
    await settle();
    assert.ok(form.textContent.includes(adminMsg(lang, "lk_locked_unsaved")) || root.textContent.includes(adminMsg(lang, "lk_locked_unsaved")), lang);
    assert.ok(!root.textContent.includes("다른 문구"), lang);
  }
});

const gates = () => body.all((e) => e.className === "lock-gate");
const confirms = () => body.all((e) => e.tagName === "dialog" && e.className.split(" ").includes("confirm"));
const hidden = () => "locked" in (body as any).dataset;
const unlockedHello = async () => {
  reset();
  state = { method: "hello", broken: false, unlocked: true };
  await startLock(() => {});
  assert.equal(hidden(), false);
};
const lockNotice = () => { state = { ...state, unlocked: false }; onLock("locked"); };
const lockReply = (unlocked: boolean) => ({ ok: true, data: { method: "hello", broken: false, unlocked, recovered: false, uac } });

test("잠금 알림은 Hub의 답을 기다리지 않고 먼저 가리고, 늦게 온 옛 답은 되돌리지 않는다", async () => {
  await unlockedHello();
  const waiting: ((v: unknown) => void)[] = [];
  answers.lockState = () => new Promise((r) => waiting.push(r));
  const old = refreshLock(); // 잠그기 전에 물은 것
  lockNotice();
  assert.equal(hidden(), true, "답이 하나도 안 왔어도 가린다");
  assert.equal(gates().length, 1);
  waiting[1]!(lockReply(false));
  await settle();
  waiting[0]!(lockReply(true)); // 늦게 온 "풀림"
  await old;
  assert.equal(hidden(), true);
});

test("Hub가 꺼진 채 잠기면 잠금 화면에 'Hub 수동 시작'이 있다", async () => {
  await unlockedHello();
  let up = false;
  answers.lockState = () => (up ? lockReply(false) : { ok: false, hubDown: true, error: "꺼짐" });
  answers.startHub = () => { up = true; return { ok: true, data: { started: true } }; };
  onLock("locked");
  await settle();
  const start = buttons(gates()[0]!).find((b) => b.textContent === adminMsg("ko", "btn_hub_start"))!;
  assert.equal(start.hidden, false);
  start.fire("click");
  await settle();
  assert.ok(calls.includes("startHub()"));
  assert.equal(start.hidden, true);
  assert.equal(hidden(), true);
});

test("잠금 화면의 Hub 시작: 잠금 상태를 다시 읽을 때까지 '시작하는 중'이 남고, 실패하면 이유를 보인다", async () => {
  await unlockedHello();
  answers.lockState = () => ({ ok: false, hubDown: true, error: "꺼짐" });
  onLock("locked");
  await settle();
  const g = gates()[0]!;
  const start = buttons(g).find((b) => b.textContent === adminMsg("ko", "btn_hub_start"))!;
  const msg = () => withClass(g, "mg-msg").at(-1)!.textContent;
  answers.startHub = () => ({ ok: false, error: "시작 실패" });
  start.fire("click");
  await settle();
  assert.deepEqual([msg(), start.disabled, start.hidden], ["시작 실패", false, false]);
  let reply!: (v: unknown) => void;
  answers.startHub = () => ({ ok: true, data: { started: true } });
  answers.lockState = () => new Promise((r) => { reply = r; });
  start.fire("click");
  await settle();
  assert.deepEqual([msg(), start.disabled], [adminMsg("ko", "hub_starting"), true]);
  reply(lockReply(false));
  await settle();
  assert.deepEqual([msg(), start.hidden, hidden()], ["", true, true]);
});

test("Hub 안내 칸: 새로고침이 끝날 때까지 '시작하는 중'이 남고 단추가 꺼져 있다", async () => {
  reset();
  answers.startHub = () => ({ ok: true, data: { started: true } });
  let done!: () => void;
  const n = createHubNotice({ hub: () => ({ state: "off", detail: "", snapshot: null, conn: null }) } as unknown as ScreenContext, () => new Promise<void>((r) => { done = r; }));
  const root = n.root as unknown as Element;
  const b = buttons(root)[0]!;
  const starting = () => root.all((e) => e.textContent === adminMsg("ko", "hub_starting")).length > 0;
  b.fire("click");
  await settle();
  assert.deepEqual([starting(), b.disabled], [true, true]);
  done();
  await settle();
  assert.deepEqual([starting(), b.disabled], [false, false]);
});

test("잠긴 뒤에 온 다시 인증 요구는 창을 열지 않고 false를 알린다", async () => {
  await unlockedHello();
  lockNotice();
  await settle();
  onLock("reauth");
  await settle();
  assert.equal(confirms().length, 0);
  assert.ok(calls.includes("lockReauthDone(false)"));
});

test("OTP 등록 비밀이 잠긴 뒤에 오면 QR 창을 열지 않고 켜지도 않는다", async () => {
  await unlockedHello();
  answers.lockEnrollStart = () => { lockNotice(); return { ok: true, data: { secret: "ABCDEFGH", qr: ["1"] } }; };
  const t = await tab();
  await t.use(1); // OTP 켜기
  assert.equal(confirms().length, 0);
  assert.ok(!calls.some((c) => c.startsWith("lockEnable")));
});

test("지우기 확인을 준비하는 사이에 잠기면 확인 창을 띄우지 않는다", async () => {
  await unlockedHello();
  answers.read = () => { lockNotice(); return { ok: false, code: "locked", error: "잠김", hubDown: false }; };
  const snapshot = { accounts: [], servers: [], dms: [], memberships: {} } as any;
  const done = await Promise.race([
    runDelete({ kind: "channel", id: "c1", name: "비밀 채널", serverName: "서버", channelIds: ["c1"] } as any, { snapshot: () => snapshot, refresh: async () => {} }),
    settle().then(() => "창이 뜸" as const),
  ]);
  assert.equal(done, false);
  assert.equal(confirms().length, 0);
});

test("잠긴 동안에는 어떤 확인 창도 열지 않고 '아니요'로 답한다", async () => {
  await unlockedHello();
  lockNotice();
  await settle();
  const answer = await Promise.race([confirmDialog({ title: "t", lines: ["비밀 채널"], ok: "o", cancel: "c" }), settle().then(() => "창이 뜸" as const)]);
  assert.equal(answer, false);
  assert.equal(confirms().length, 0);
});

test("잠금 화면의 '복구' 확인 창은 잠긴 동안에도 열린다", async () => {
  await unlockedHello();
  lockNotice();
  await settle();
  buttons(gates()[0]!).find((b) => b.textContent === adminMsg("ko", "lk_recover"))!.fire("click");
  await settle();
  assert.equal(confirms().length, 1);
});

test("되살리기 답을 기다리는 사이에 잠기면 이름 충돌 확인 창을 띄우지 않는다", async () => {
  await unlockedHello();
  answers.restoreTrash = () => { lockNotice(); return { ok: false, code: "name_conflict", conflicts: [{ kind: "channel", name: "비밀 채널", to: "비밀 채널-2" }], error: "충돌", hubDown: false }; };
  const item = { id: "t1", kind: "channel", name: "비밀 채널", deletedAt: 0, bytes: 1, restorable: true } as any;
  const screen = createTrashScreen({ hub: () => ({ snapshot: { trash: [item] } }), refresh: async () => {} } as any);
  screen.update({ id: 1, screen: "trash", chat: null } as any);
  const root = screen.root as unknown as Element;
  withClass(root, "trash-restore")[0]!.fire("click");
  await settle();
  withClass(confirms()[0]!, "primary")[0]!.fire("click"); // 첫 확인(잠기기 전)
  await settle();
  assert.equal(confirms().length, 0);
  assert.equal(calls.filter((c) => c.startsWith("restoreTrash")).length, 1);
});
