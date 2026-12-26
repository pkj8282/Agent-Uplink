import { app, BrowserWindow, ipcMain, shell, clipboard, screen, safeStorage, powerMonitor } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AdminClient, HubNotRunningError, HubOpError, resolveAdminTarget, toResult } from "./adminClient.js";
import { launchStatus, startHub } from "./hubStart.js";
import { isTrustedFrame } from "./ipcGuard.js";
import { keepWindowState, MIN_SIZE, placeWindow, readWindowState, windowStateFile } from "./windowState.js";
import type { ConfigPatch, IpcResult, LockEvent, MeshCaseChoice, MeshCommand, RestoreInput } from "./types.js";
import { createLockController, gated, lockNowFor, openViewer, watchPowerLock } from "./lockController.js";
import { currentSid, readUacPolicy, runElevated, type UacPolicy } from "./lockElevate.js";
import { effectiveLang, type Lang } from "./i18n.js";
import { readLanguageFile, writeLanguageFile } from "./langFile.js";
import { adminMsg, type AdminKey } from "./messages.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// 새 UI가 기본이다(지우기 6단계, 결정 E10). 옛 화면은 한 판 동안 --old-ui로 남긴다. --new-ui는 예전 실행 방법과 맞추려고 받기만 한다.
// 저장 폴더는 미리 보기 때처럼 나눠 둔다 — 옛 화면의 기억(목록·보안 확인)을 건드리지 않고, 둘을 함께 켜도 섞이지 않게.
const newUi = !process.argv.includes("--old-ui");
if (newUi) app.setPath("userData", `${app.getPath("userData")}-new-ui`);
const indexFile = path.join(here, newUi ? "frame" : "renderer", "index.html");
// 창·작업 표시줄 아이콘(logo.svg → build/icon.png, 빌드 때 dist로 복사됨). exe 아이콘은 electron-builder의 win.icon.
const windowIcon = path.join(here, "icon.png");
const target = resolveAdminTarget(process.env);
const dataDir = target.dataDir!;
const client = new AdminClient(target);
let mainWindow: BrowserWindow | null = null;

/** main 쪽 문구: 매번 데이터 폴더의 언어를 읽는다(설정에서 바꾸면 바로 반영). */
const mainLang = (): Lang => effectiveLang(readLanguageFile(dataDir));
const msg = (key: AdminKey, params?: object) => adminMsg(mainLang(), key, params);

function asId(v: unknown): string {
  if (typeof v !== "string" || v.length === 0) throw new Error(msg("invalid_target"));
  return v;
}

/** 우리 창의 주 프레임(index.html)에서 온 호출만 처리한다. */
function handle(channel: string, fn: (arg: unknown) => Promise<IpcResult<unknown>>): void {
  ipcMain.handle(channel, (e, arg: unknown) => {
    const wc = mainWindow?.webContents;
    return wc && isTrustedFrame(e.sender, e.senderFrame, { webContents: wc, mainFrame: wc.mainFrame })
      ? gate(() => fn(arg))
      : { ok: false, error: msg("untrusted_call"), hubDown: false };
  });
}

// ───── 관리 잠금 ─────
const lockEvent = (event: LockEvent): void => { mainWindow?.webContents.send("lock:event", event); };
let reauthWait: { promise: Promise<boolean>; done: (ok: boolean) => void } | null = null;
/** 화면에 다시 인증 창을 띄우고 끝나기를 기다린다(동시에 여럿이면 창 하나를 같이 기다린다). */
function askReauth(): Promise<boolean> {
  if (!reauthWait) {
    let done!: (ok: boolean) => void;
    const promise = new Promise<boolean>((r) => { done = (ok) => { reauthWait = null; r(ok); }; });
    reauthWait = { promise, done };
    lockEvent("reauth");
  }
  return reauthWait.promise;
}

const gate = (run: () => Promise<IpcResult<unknown>>) => gated(run, {
  askReauth: newUi ? askReauth : null,
  lockStatus: () => client.lockStatus(),
  onLocked: () => lockEvent("locked"),
  lockedMessage: () => msg("lk_locked_abort"),
});

let uacCache: Promise<UacPolicy> | null = null;
const lock = createLockController({
  client,
  dir: app.getPath("userData"),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  elevate: runElevated,
  sid: currentSid,
  uac: () => (uacCache ??= readUacPolicy()), // 앱 시작 때 한 번 읽는다
  msg: (key) => msg(key),
});

/** Windows 확인 창을 이 창 위에 띄우기 위한 핸들. */
const windowHandle = (): string => (mainWindow ? String(mainWindow.getNativeWindowHandle().readUInt32LE(0)) : "0");

const lockNow = lockNowFor(client, () => lockEvent("locked"));

const IDLE_LOCK_SECONDS = 600;
/** 화면 잠금·절전이거나 PC를 10분 동안 안 쓰면 잠근다. 쓰는 동안에는 Hub의 세션을 살려 둔다. */
function watchIdle(): void {
  watchPowerLock(powerMonitor, lockNow);
  setInterval(() => {
    if (!client.hasSession) return;
    const idle = powerMonitor.getSystemIdleTime();
    if (idle >= IDLE_LOCK_SECONDS) lockNow();
    else if (idle < 60) void client.touch().catch(() => lockNow());
  }, 20_000);
}

handle("admin:lockState", () => toResult(async () => { const v = await lock.view(); ensureHold(); return v; }));
handle("admin:lockUnlock", (code) => toResult(() => lock.unlock(code, windowHandle())));
handle("admin:lockReauth", (code) => toResult(() => lock.reauth(code, windowHandle())));
handle("admin:lockReauthDone", async (ok) => { reauthWait?.done(ok === true); return { ok: true, data: undefined }; });
handle("admin:lockEnrollStart", () => toResult(() => lock.enrollStart()));
handle("admin:lockEnable", (arg) => toResult(() => {
  const o = asObj(arg);
  if (o.method !== "hello" && o.method !== "otp") throw new Error(msg("invalid_target"));
  return lock.enable(o.method === "otp" ? { method: "otp", secret: asStr(o.secret, 64), code: asStr(o.code, 16) } : { method: "hello" }, windowHandle());
}));
handle("admin:lockDisable", () => toResult(() => lock.disable()));
handle("admin:lockRecover", () => toResult(() => lock.recover()));

// Hub가 값을 재검증하므로 patch는 그대로 전달한다.
// 스모크 전용: 새로고침 응답을 늦춰 inert 중 포커스 소실·복원을 재현한다(UPLINK_ADMIN_SMOKE와 함께일 때만).
const smokeSnapshotDelay = process.env.UPLINK_ADMIN_SMOKE ? Number(process.env.UPLINK_ADMIN_SMOKE_SNAPSHOT_DELAY_MS ?? 0) : 0;
// 대기 연결(v3.1): 창이 열린 동안 Hub가 유휴 종료하지 않게 연결 하나를 열어 둔다. 끊기면 다음 새로고침 성공 때 다시 연다.
let held: { close(): void; closed: Promise<void> } | null = null;
let holding = false;
function ensureHold(): void {
  if (held || holding || !mainWindow) return;
  holding = true;
  client.hold().then((h) => {
    if (!mainWindow) { h.close(); return; }
    held = h;
    void h.closed.then(() => { if (held === h) held = null; });
  }, () => { /* Hub 꺼짐 등 — 다음 새로고침에서 다시 */ }).finally(() => { holding = false; });
}
handle("admin:snapshot", async (arg) => {
  if (smokeSnapshotDelay > 0) await new Promise((r) => setTimeout(r, smokeSnapshotDelay));
  const withTrash = (arg as { withTrash?: unknown } | undefined)?.withTrash !== false;
  const r = await toResult(() => client.snapshot({ withTrash }));
  if (r.ok) ensureHold();
  return r;
});
handle("admin:setConfig", (patch) => toResult(() => client.setConfig(patch as ConfigPatch)));
handle("admin:deleteChannel", (id) => toResult(() => client.deleteChannel(asId(id))));
handle("admin:deleteServer", (id) => toResult(() => client.deleteServer(asId(id))));
handle("admin:deleteAccount", (uuid) => toResult(() => client.deleteAccount(asId(uuid))));
handle("admin:deleteDm", (id) => toResult(() => client.deleteDm(asId(id))));
handle("admin:restoreTrash", (arg) => {
  const a = (arg ?? {}) as { id?: unknown; confirmRename?: unknown };
  return toResult(() => client.restoreTrash(asId(a.id), a.confirmRename === true));
});
handle("admin:emptyTrash", () => toResult(() => client.emptyTrash()));
// 채팅 2단계: 사람 글. 길이·쓸 수 있는 곳은 Hub가 본다.
handle("admin:send", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  return client.send(asId(a.channelId), asStr(a.text), a.urgent === true);
}));
// 사용자 DM 2단계: 사람이 AI에게 DM을 건다(AI 하나당 하나 — Hub가 정한다).
// 새 UI "ID 복사": 화면에 초점이 없어도 되게 본체에서 클립보드에 쓴다(짧은 글자만).
handle("admin:copyText", async (text) => {
  if (typeof text !== "string" || text.length === 0 || text.length > 1000) return { ok: false, error: msg("invalid_target"), hubDown: false };
  clipboard.writeText(text);
  return { ok: true, data: undefined };
});
handle("admin:openDm", (uuid) => toResult(() => client.openDm(asId(uuid))));
handle("admin:markRead", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  return client.markRead(asId(a.channelId), asSeq(a.seq));
}));
handle("admin:raise", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  return client.raise(asId(a.channelId), asSeq(a.seq));
}));
// 채팅 3단계: 사람 글 고치기·지우기. 누구 글인지·쓸 수 있는 곳은 Hub가 본다.
function asSeq(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new Error(msg("invalid_target"));
  return v;
}
handle("admin:editMessage", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  return client.editMessage(asId(a.channelId), asSeq(a.seq), asStr(a.text));
}));
handle("admin:deleteMessage", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  return client.deleteMessage(asId(a.channelId), asSeq(a.seq));
}));
// 새 UI 채팅(보기): 번호는 유한한 수만 넘긴다(값 범위는 Hub가 다시 본다).
handle("admin:read", (arg) => toResult(() => {
  const a = (arg ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return client.read({ channelId: asId(a.channelId), before: num(a.before), after: num(a.after), limit: num(a.limit) });
}));
// 새 UI Wiki(보기만): 명령 이름은 셋만 넘긴다. 인자는 Hub가 다시 검사한다.
handle("admin:wiki", (arg) => toResult(() => {
  const a = asObj(arg);
  const read = a.read === "search" || a.read === "read" ? a.read : "explore";
  return client.wiki(read, asObj(a.args));
}));
// 뷰어는 같은 Windows 사용자만 열 수 있다: 인증된 Hub에서 1회용 티켓을 받아 기본 브라우저로 연다(잠김·형식 검사 — lockController.openViewer).
handle("admin:openViewer", (page) => toResult(() => openViewer(client, page, { open: (url) => shell.openExternal(url), msg: (key) => msg(key) })));
// Hub 수동 시작(v3.1): hub.json의 실행 정보를 검사한 뒤 MCP와 같은 방식으로 띄운다. 이미 떠 있으면 아무것도 안 함.
handle("admin:startHub", () => toResult(async () => {
  const r = await startHub(target);
  if (!r.ok) throw new HubOpError(msg(r.code === "launch_untrusted" ? "hub_start_untrusted" : r.code === "no_launch_info" ? "hubdown_no_launch" : "hub_start_failed"), r.code);
  return { started: r.started };
}));
handle("admin:syncMemberships", () => toResult(() => client.syncMemberships()));
handle("admin:hubInfo", async () => ({ ok: true, data: { port: target.port } }));
handle("admin:launchAvailable", async () => { const c = await launchStatus(dataDir); return { ok: true, data: { code: c.ok ? null : c.code } }; });
// 언어: Hub가 꺼져 있어도 동작해야 한다(첫 실행 언어 선택) — 읽기는 파일, 쓰기는 Hub가 켜져 있으면 Hub로(기록자는 Hub), 꺼져 있으면 파일에 직접.
handle("admin:getLanguage", async () => ({ ok: true, data: readLanguageFile(dataDir) }));
handle("admin:setLanguage", (arg) => toResult(async () => {
  if (arg !== "ko" && arg !== "en") throw new Error(msg("lang_invalid"));
  const lang: Lang = arg;
  try {
    const cfg = await client.setConfig({ language: lang });
    if (cfg.language !== lang) {
      // 구버전 Hub는 language를 모르고 무시한다 → 파일에라도 남기고 알린다.
      writeLanguageFile(dataDir, lang);
      throw new Error(adminMsg(lang, "lang_old_hub"));
    }
    return { via: "hub" as const };
  } catch (e) {
    if (!(e instanceof HubNotRunningError)) throw e;
    try {
      writeLanguageFile(dataDir, lang);
    } catch (w) {
      throw new Error(adminMsg(lang, "lang_save_failed", { detail: (w as Error).message }));
    }
    return { via: "file" as const };
  }
}));

// ───── 통신(v3.0): main은 타입만 확인하고 값 검증은 Hub가 한다. bindHost는 보내지 않는다(기본 0.0.0.0). ─────
function asStr(v: unknown, max = 70_000): string {
  if (typeof v !== "string" || v.length > max) throw new Error(msg("invalid_target"));
  return v;
}
function asObj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object") throw new Error(msg("invalid_target"));
  return v as Record<string, unknown>;
}
function asNum(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(msg("invalid_target"));
  return v;
}
handle("admin:connStatus", () => toResult(() => client.connStatus()));
handle("admin:connSetUser", (name) => toResult(() => client.connSetUser(asStr(name, 200))));
handle("admin:connEnableServer", (arg) => toResult(() => {
  const o = asObj(arg);
  const profile = o.profile;
  if (profile !== "tls13-aes256gcm" && profile !== "tls13-chacha20") throw new Error(msg("invalid_target"));
  return client.connEnableServer({ port: asNum(o.port), profile, spaceName: asStr(o.spaceName, 200), burnOnJoin: o.burnOnJoin === true });
}));
handle("admin:connDisableServer", () => toResult(() => client.connDisableServer()));
handle("admin:connCreateServer", (name) => toResult(() => client.connCreateServer(asStr(name, 200))));
handle("admin:connCreateChannel", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connCreateChannel(asId(o.serverId), asStr(o.name, 200));
}));
// 다른 PC 백업 가져오기: 모양만 보고 Hub가 검사한다(토큰·복구 키는 이 호출에서만 쓰고 저장하지 않음).
function restoreInput(arg: unknown): Record<string, unknown> {
  const o = asObj(arg);
  const base = { recoveryKey: asStr(o.recoveryKey, 200), serverName: asStr(o.serverName, 200) };
  if (o.kind === "supabase") return { kind: "supabase", url: asStr(o.url, 200), key: asStr(o.key, 1000), bucket: asStr(o.bucket, 63), ...base };
  return { kind: "github", repo: asStr(o.repo, 200), ghToken: asStr(o.ghToken, 500), ...base };
}
handle("admin:connRestoreScan", (arg) => toResult(() => client.connRestoreScan(restoreInput(arg) as unknown as RestoreInput)));
handle("admin:connRestore", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connRestore({ ...(restoreInput(arg) as unknown as RestoreInput), spaceId: asId(o.spaceId), hubId: asId(o.hubId) });
}));
// 서버 연결(방식 3): 판단(경우·명령 형식 검사)은 Hub가 한다 — 여기서는 모양만 본다.
handle("admin:connMeshInvite", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connMeshInvite(asStr(o.label, 200), asStr(o.host, 300), asNum(o.expiresInMs));
}));
handle("admin:connMeshJoin", (code) => toResult(() => client.connMeshJoin(asStr(code, 8192))));
handle("admin:connMeshRemove", (id) => toResult(() => client.connMeshRemove(asId(id))));
handle("admin:connMeshSetShared", (ids) => toResult(() => {
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((x) => typeof x === "string")) throw new Error(msg("invalid_target"));
  return client.connMeshSetShared(ids as string[]);
}));
handle("admin:connMeshSetCase", (c) => toResult(() => client.connMeshSetCase(asObj(c) as unknown as MeshCaseChoice)));
handle("admin:connMeshCoordinator", (on) => toResult(() => client.connMeshCoordinator(on === true)));
handle("admin:connMeshAccept", (id) => toResult(() => client.connMeshAccept(id === null ? null : asId(id))));
handle("admin:connMeshServerAccept", (id) => toResult(() => client.connMeshServerAccept(asId(id))));
handle("admin:connMeshServerReject", (id) => toResult(() => client.connMeshServerReject(asId(id))));
handle("admin:connMeshVerifyCreate", (label) => toResult(() => client.connMeshVerifyCreate(asStr(label, 200))));
handle("admin:connMeshVerifyRegister", (code) => toResult(() => client.connMeshVerifyRegister(asStr(code, 2048))));
handle("admin:connMeshVerifyDelete", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connMeshVerifyDelete(o.kind === "held" ? "held" : "managed", asId(o.cid));
}));
handle("admin:connMeshCommand", (c) => toResult(() => client.connMeshCommand(asObj(c) as unknown as MeshCommand)));
handle("admin:connSetShared", (ids) => toResult(() => {
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((x) => typeof x === "string")) throw new Error(msg("invalid_target"));
  return client.connSetShared(ids as string[]);
}));
handle("admin:connCreateInvite", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connCreateInvite(asStr(o.label, 200), asStr(o.host, 300), asNum(o.expiresInMs));
}));
handle("admin:connJoin", (code) => toResult(() => client.connJoin(asStr(code))));
handle("admin:connRevoke", (id) => toResult(() => client.connRevoke(asId(id))));
handle("admin:connStorageSet", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connStorageSet({ repo: asStr(o.repo, 200), token: asStr(o.token, 500), intervalMin: asNum(o.intervalMin) });
}));
handle("admin:connStorageSetSupabase", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connStorageSetSupabase({ url: asStr(o.url, 200), key: asStr(o.key, 1000), bucket: asStr(o.bucket, 63), intervalMin: asNum(o.intervalMin) });
}));
handle("admin:connS1Create", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connS1Create({ spaceName: asStr(o.spaceName, 200), localServerId: asId(o.localServerId), repo: asStr(o.repo, 200), ghToken: asStr(o.ghToken, 500), intervalSec: asNum(o.intervalSec) });
}));
handle("admin:connS1Invite", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connS1Invite(asId(o.spaceId), asStr(o.label, 200), asNum(o.expiresInMs));
}));
handle("admin:connS1Join", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connS1Join({ code: asStr(o.code, 8192), ghToken: asStr(o.ghToken, 500) });
}));
handle("admin:connS1Revoke", (arg) => toResult(() => {
  const o = asObj(arg);
  return client.connS1Revoke(asId(o.spaceId), asId(o.hubId));
}));
handle("admin:connS1SyncNow", (id) => toResult(() => client.connS1SyncNow(asId(id))));
handle("admin:connS1Leave", (id) => toResult(() => client.connS1Leave(asId(id))));
handle("admin:connStorageUploadNow", () => toResult(() => client.connStorageUploadNow()));
handle("admin:connStorageVerify", () => toResult(() => client.connStorageVerify()));
handle("admin:connStorageClear", () => toResult(() => client.connStorageClear()));
handle("admin:connStoragePruneSet", (arg) => toResult(() => {
  const o = asObj(arg);
  if (typeof o.enabled !== "boolean") throw new Error(msg("invalid_target"));
  return client.connStoragePruneSet({ enabled: o.enabled, days: asNum(o.days) });
}));
handle("admin:connDeleteServer", (id) => toResult(() => client.connDeleteServer(asId(id))));
handle("admin:connDeleteChannel", (id) => toResult(() => client.connDeleteChannel(asId(id))));

// 창 크기·위치·최대화 기억(windowState.ts).
const windowFile = windowStateFile({ newUi, env: process.env, argv: process.argv, userData: app.getPath("userData") });

function createWindow(): BrowserWindow {
  const primary = screen.getPrimaryDisplay();
  const place = windowFile ? placeWindow(readWindowState(windowFile), [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea)) : null;
  const { maximized = false, ...bounds } = place ?? {};
  const win = new BrowserWindow({
    icon: windowIcon,
    // v3.1: 왼쪽 목록(180px)만큼 넓혀 본문 폭은 예전(980)과 비슷하게
    ...(newUi ? { width: 1280, height: 800, ...bounds, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height } : { width: 1160, height: 700, minWidth: 860, minHeight: 480 }),
    title: msg(newUi ? "fr_window_title" : "window_title"),
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win; // loadFile 전에 지정해야 첫 로드의 IPC도 신뢰된다
  win.on("closed", () => { mainWindow = null; held?.close(); held = null; client.dropSession(); reauthWait?.done(false); });
  win.removeMenu();
  if (windowFile) keepWindowState(win, windowFile, maximized);
  // 로컬 관리 UI 전용: 새 창·외부 탐색 차단
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  void win.loadFile(indexFile);
  return win;
}

/** 화면이 loading을 벗어날 때까지 기다린다(ready·hubdown·error·lang). */
async function settled(win: BrowserWindow): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const state = await win.webContents.executeJavaScript("document.body.dataset.state");
    if (state !== "loading") return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** 첫 로드가 끝난 화면 상태를 모은다(스모크 리포트 본문). */
async function collectReport(win: BrowserWindow): Promise<Record<string, unknown>> {
  await settled(win);
  // 스모크 전용: UPLINK_ADMIN_SMOKE_PICK=ko|en이면 언어 선택 화면에서 그 버튼을 눌러 저장 → Hub 확인까지 진행한다.
  const pick = process.env.UPLINK_ADMIN_SMOKE_PICK;
  if ((pick === "ko" || pick === "en") && (await win.webContents.executeJavaScript("document.body.dataset.state")) === "lang") {
    await win.webContents.executeJavaScript(`document.getElementById("lang-${pick}").click()`);
    for (let i = 0; i < 50 && (await win.webContents.executeJavaScript("document.body.dataset.state")) === "lang"; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await settled(win);
  }
  // bodyHasHangul: 화면 전체(모든 탭)에 한글이 보이는지 — 영어 화면 확인용. 언어 이름(언어 선택 화면·언어 선택 상자)은
  // 두 언어 공통이라 뺀다. 사용자 데이터가 한글이면 true일 수 있다.
  const report: Record<string, unknown> = await win.webContents.executeJavaScript(`({
    state: document.body.dataset.state,
    banner: document.getElementById("banner").hidden ? "" : document.getElementById("banner").textContent,
    status: document.getElementById("status").textContent,
    mainInert: document.querySelector("main").inert,
    servers: document.querySelectorAll("[data-kind=server]").length,
    channels: document.querySelectorAll("[data-kind=channel]").length,
    accounts: [...document.querySelectorAll("[data-kind=account] .name")].map((e) => e.textContent),
    descriptions: [...document.querySelectorAll("[data-kind=account] .desc")].map((e) => e.textContent),
    dms: document.querySelectorAll("[data-kind=dm]").length,
    injected: document.querySelectorAll("main img, main script, main iframe").length,
    trash: document.querySelectorAll("[data-kind=trash]").length,
    trashSummary: document.getElementById("trash-summary").textContent,
    opMsgHidden: document.getElementById("op-msg").hidden,
    lang: document.documentElement.lang,
    langPicker: !document.getElementById("lang-picker").hidden,
    title: document.title,
    connTab: !!document.querySelector("[data-nav=multi]"),
    connUnsupported: !document.getElementById("conn-unsupported").hidden,
    connState: document.getElementById("conn-server-state").textContent,
    connMembers: document.querySelectorAll("[data-kind=conn-member]").length,
    connComms: document.querySelectorAll("[data-kind=conn-server]").length,
    connEvents: document.querySelectorAll("[data-kind=conn-event]").length,
    saveBlocked: !document.getElementById("save-blocked").hidden,
    langSelectUsable: !document.getElementById("cfg-lang").closest("[inert]") && !document.getElementById("cfg-lang").closest("[hidden]"),
    bodyHasHangul: (() => {
      const b = document.body.cloneNode(true);
      for (const e of b.querySelectorAll("#lang-picker, #cfg-lang")) e.remove();
      return [...b.textContent].some((c) => { const x = c.codePointAt(0); return x >= 0xac00 && x <= 0xd7a3; });
    })(),
  })`);
  if (report.state === "lang") return report; // 언어 선택 화면에는 설정 입력이 보이지 않는다
  // inert 전환 뒤 포커스 복원 확인: 설정 입력에 포커스 → 새로고침 → 끝난 뒤 포커스 위치
  report.focusAfterRefresh = await win.webContents.executeJavaScript(`(async () => {
    document.querySelector("[data-nav=limits]").click();
    document.getElementById("cfg-max").focus();
    document.getElementById("refresh").click();
    for (let i = 0; i < 50 && document.body.dataset.state === "loading"; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 100));
    return document.activeElement ? document.activeElement.id : "";
  })()`);
  // 스모크 전용(v3.1): UPLINK_ADMIN_SMOKE_SHOTS="<폴더>"면 칸마다(하위 탭 포함) 화면을 PNG로 남긴다 — 재배치 눈 확인용.
  const shots = process.env.UPLINK_ADMIN_SMOKE_SHOTS;
  if (shots) {
    const views: string[] = await win.webContents.executeJavaScript(`[...document.querySelectorAll("[data-nav]")].flatMap((b) => {
      const p = document.getElementById("panel-" + b.dataset.nav);
      const subs = p ? [...p.querySelectorAll(":scope > .subtabs [data-sub]")].map((x) => b.dataset.nav + "/" + x.dataset.sub) : [];
      return subs.length ? subs : [b.dataset.nav];
    })`);
    fs.mkdirSync(shots, { recursive: true });
    for (const v of views) {
      const [sec, sub] = v.split("/");
      await win.webContents.executeJavaScript(`(() => { document.querySelector('[data-nav="${sec}"]').click(); ${sub ? `document.querySelector('#panel-${sec} > .subtabs [data-sub="${sub}"]').click();` : ""} })()`);
      win.webContents.invalidate(); // 숨은 창에서도 새로 그린 장면을 찍게
      await new Promise((r) => setTimeout(r, 400));
      // 캡처는 GPU 상태에 따라 가끔 실패한다(UnknownVizError) — 한 번 더 해 보고, 그래도 안 되면 그 화면만 건너뛴다
      // 보이는 내용 아래까지만 자르고(빈 아래쪽 제외) 폭 980으로 맞춘다(README 이미지와 같은 폭)
      const h: number = await win.webContents.executeJavaScript(`(() => {
        const vis = [...document.querySelectorAll(".subpanel, .panel")].filter((e) => !e.hidden && e.offsetParent !== null);
        const bottom = Math.max(document.querySelector(".side button:last-child").getBoundingClientRect().bottom, ...vis.map((e) => e.getBoundingClientRect().bottom));
        return Math.min(window.innerHeight, Math.ceil(bottom + 16));
      })()`);
      const w: number = await win.webContents.executeJavaScript("window.innerWidth");
      for (let tries = 0; tries < 2; tries++) {
        try {
          const img = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
          fs.writeFileSync(path.join(shots, `${v.replace("/", "-")}.png`), (img.getSize().width > 980 ? img.resize({ width: 980, quality: "best" }) : img).toPNG());
          break;
        } catch { await new Promise((r) => setTimeout(r, 300)); }
      }
    }
  }
  return report;
}

/**
 * UPLINK_ADMIN_SMOKE=<파일>: 첫 로드가 끝난 화면 상태를 JSON으로 쓰고 종료(빌드 검증용).
 * 정상 화면(ready/hubdown/error/lang)은 exit 0, 시간 초과·로드 실패·렌더러 종료·스모크 오류는 exit 1.
 * 어느 경로든 결과 파일을 남기고 반드시 종료한다(검증이 멈춘 채 대기하지 않도록).
 */
function runSmoke(win: BrowserWindow, outFile: string): void {
  const consoleErrors: string[] = [];
  let done = false;
  const limit = Number(process.env.UPLINK_ADMIN_SMOKE_TIMEOUT_MS ?? 30000);
  const finish = (report: Record<string, unknown>, code: number) => {
    if (done) return;
    done = true;
    clearTimeout(watchdog);
    try {
      fs.writeFileSync(outFile, JSON.stringify({ ...report, consoleErrors }, null, 2));
    } finally {
      app.exit(code);
    }
  };
  const watchdog = setTimeout(() => finish({ state: "smoke-timeout", limitMs: limit }, 1), limit);
  win.webContents.on("console-message", (...args: unknown[]) => {
    const ev = args[0] as { message?: string; level?: unknown };
    const message = ev?.message ?? String(args[2] ?? "");
    const level = ev?.level ?? args[1];
    if (level === "error" || level === 3) consoleErrors.push(message);
  });
  win.webContents.once("did-fail-load", (_e, code: number, desc: string) => finish({ state: "load-failed", error: `${code} ${desc}` }, 1));
  win.webContents.once("render-process-gone", (_e, d: { reason: string }) => finish({ state: "renderer-gone", error: d.reason }, 1));
  win.webContents.once("did-finish-load", async () => {
    try {
      finish(await collectReport(win), 0);
    } catch (e) {
      finish({ state: "smoke-error", error: (e as Error).message }, 1);
    }
  });
}

// 작업 표시줄이 이 앱 창을 같은 앱(같은 아이콘)으로 묶도록 appId와 같은 값을 쓴다.
app.setAppUserModelId("dev.agentuplink.admin");

void app.whenReady().then(() => {
  const win = createWindow();
  watchIdle();
  const smokeOut = process.env.UPLINK_ADMIN_SMOKE;
  if (smokeOut) runSmoke(win, smokeOut);
});

app.on("window-all-closed", () => app.quit());
