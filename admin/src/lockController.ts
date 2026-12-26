// 관리 잠금의 앱 쪽 절차(main 프로세스). 확인은 Hub가 하고, 앱은 비밀을 보관해 건네고 HKLM 쓰기를 상승시킨다.
// electron에 기대지 않는다(암호화·상승·SID는 밖에서 받는다) — 시험할 수 있게.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { HubOpError, type AdminClient, type LockProof } from "./adminClient.js";
import { elevatedScript, type ElevateResult, type LockAction, type UacPolicy } from "./lockElevate.js";
import { otpauthUri, qrRows } from "./lockQr.js";
import { isViewerUrl } from "./auth.js";
import type { IpcResult, LockEnrollment, LockMethod, LockView } from "./types.js";
import type { AdminKey } from "./messages.js";

export interface LockDeps {
  client: AdminClient;
  /** OTP 비밀(암호화)과 "켰음" 표식을 두는 폴더(앱 저장 폴더). */
  dir: string;
  /** Electron safeStorage 비동기 API(DPAPI). */
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
  elevate(script: string): Promise<ElevateResult>;
  sid(): Promise<string>;
  uac(): Promise<UacPolicy>;
  msg(key: AdminKey): string;
}

/**
 * Hub가 "다시 인증"을 요구하면 창에서 인증받고 같은 명령을 한 번 더 보낸다. "잠김"이면 잠금 화면.
 * 인증 창이 뜬 사이에 잠겨서 창이 닫혔으면 "다시 인증 필요"가 아니라 "잠겨서 안 했다"로 답한다.
 * askReauth가 null이면(옛 화면에는 창이 없다) 오류를 그대로 돌려준다.
 */
export async function gated(run: () => Promise<IpcResult<unknown>>, o: {
  askReauth: (() => Promise<boolean>) | null;
  lockStatus(): Promise<{ method: LockMethod | null; unlocked: boolean }>;
  onLocked(): void;
  lockedMessage(): string;
}): Promise<IpcResult<unknown>> {
  let r = await run();
  if (!r.ok && r.code === "reauth_required" && o.askReauth) {
    if (await o.askReauth()) r = await run();
    else {
      const s = await o.lockStatus().catch(() => null);
      if (s?.method && !s.unlocked) r = { ok: false, code: "locked", error: o.lockedMessage(), hubDown: false };
    }
  }
  if (!r.ok && r.code === "locked") o.onLocked();
  return r;
}

/** 화면 잠금·유휴 때 잠근다. 세션이 없어도(해제 중·Hub가 막 끝남) 버리고 화면에 알린다. */
export const lockNowFor = (client: { dropSession(): void }, notify: () => void) => (): void => {
  client.dropSession();
  notify();
};

/** 화면 잠금(Win+L)과 절전이면 잠근다(주인 결정 2026-12-26). resume에는 아무것도 하지 않는다 — 잠긴 채 깨어난다. */
export function watchPowerLock(power: { on(event: "lock-screen" | "suspend", listener: () => void): unknown }, lockNow: () => void): void {
  power.on("lock-screen", lockNow);
  power.on("suspend", lockNow);
}

/**
 * 브라우저 뷰어 열기. 뷰어 표는 client.key만으로 나오므로 잠겨 있으면 여기서 막고(옛 Hub는 잠금이 없다),
 * 표를 받는 사이에 잠겨도 열지 않는다.
 */
export async function openViewer(client: AdminClient, page: unknown, o: { open(url: string): Promise<void>; msg(key: AdminKey): string }): Promise<void> {
  const since = client.lockEpoch;
  const locked = () => new HubOpError(o.msg("lk_locked_error"), "locked");
  const state = await client.lockStatus().catch((e: unknown) => { if (e instanceof HubOpError && e.code === "old_hub_no_op") return null; throw e; });
  if (state?.method && !client.hasSession) throw locked();
  const url = await client.viewerTicket(page === "wiki" ? "wiki" : undefined);
  if (client.lockEpoch !== since) throw locked();
  if (!isViewerUrl(url)) throw new Error(o.msg("bad_viewer_url"));
  await o.open(url);
}

export function createLockController(d: LockDeps) {
  const secretFile = path.join(d.dir, "lock-otp.bin");
  const marker = path.join(d.dir, "lock-on.json");
  const fail = (key: AdminKey, code: string) => new HubOpError(d.msg(key), code);

  /** 지금 수단에 맞는 증명. 비밀 파일이 없거나 못 풀면 빈 비밀을 보낸다(Hub가 "복구 필요"로 답한다). */
  async function proofFor(method: LockMethod | null, code: unknown, hwnd: string): Promise<LockProof> {
    if (method !== "otp") return { hwnd };
    let secret = "";
    try { secret = await d.decrypt(fs.readFileSync(secretFile)); } catch { /* 없음·손상 */ }
    return { secret, code: typeof code === "string" ? code : "" };
  }

  async function write(action: LockAction): Promise<void> {
    const r = await d.elevate(elevatedScript(await d.sid(), action));
    if (r !== "ok") throw fail(r === "canceled" ? "lk_uac_canceled" : "lk_uac_failed", `elevate_${r}`);
  }

  async function requireUac(): Promise<void> {
    if ((await d.uac()).uacOff) throw fail("lk_uac_off_block", "uac_off");
  }

  function forget(): void {
    for (const f of [secretFile, `${secretFile}.new`, marker]) fs.rmSync(f, { force: true });
    d.client.dropSession();
  }

  return {
    async view(): Promise<LockView> {
      const s = await d.client.lockStatus();
      // 켰던 적이 있는데 지금 꺼져 있으면 이 앱 밖(복구·다른 판)에서 꺼진 것 — 한 번 알린다
      let recovered = false;
      if (!s.method && fs.existsSync(marker)) { recovered = true; fs.rmSync(marker, { force: true }); fs.rmSync(secretFile, { force: true }); }
      if (s.method && !fs.existsSync(marker)) { fs.mkdirSync(d.dir, { recursive: true }); fs.writeFileSync(marker, "{}"); }
      return { ...s, recovered, uac: await d.uac() };
    },
    async unlock(code: unknown, hwnd: string): Promise<void> {
      const since = d.client.lockEpoch; // 상태를 묻는 동안의 잠금도 놓치지 않게
      const { method } = await d.client.lockStatus();
      await d.client.unlock(await proofFor(method, code, hwnd), since);
    },
    async reauth(code: unknown, hwnd: string): Promise<void> {
      const { method } = await d.client.lockStatus();
      await d.client.reauth(await proofFor(method, code, hwnd));
    },
    /** 새 OTP 비밀과 그 등록 QR(켜져 있으면 다시 인증이 필요하다). */
    async enrollStart(): Promise<LockEnrollment> {
      await requireUac(); // 휴대폰에 쓸 수 없는 항목이 남지 않게, QR을 보이기 전에
      const secret = await d.client.lockEnroll();
      return { secret, qr: qrRows(otpauthUri(secret)) };
    },
    async enable(o: { method: LockMethod; secret?: string; code?: string }, hwnd: string): Promise<void> {
      const started = d.client.lockEpoch;
      await requireUac();
      await d.client.lockEnrollCheck(o.method === "otp" ? { method: "otp", secret: o.secret, code: o.code } : { method: "hello", hwnd });
      fs.mkdirSync(d.dir, { recursive: true });
      if (o.method === "otp") {
        fs.writeFileSync(`${secretFile}.new`, await d.encrypt(o.secret!));
        try {
          await write({ kind: "set", method: "otp", secretHash: createHash("sha256").update(o.secret!, "utf8").digest("hex") });
        } catch (e) {
          fs.rmSync(`${secretFile}.new`, { force: true });
          throw e;
        }
        fs.renameSync(`${secretFile}.new`, secretFile);
      } else {
        await write({ kind: "set", method: "hello" });
        fs.rmSync(secretFile, { force: true });
      }
      fs.writeFileSync(marker, "{}");
      const lockedMeanwhile = d.client.lockEpoch !== started;
      d.client.dropSession();
      const since = d.client.lockEpoch;
      if ((await d.client.lockStatus()).method !== o.method) throw fail("lk_uac_failed", "elevate_failed");
      // OTP는 방금 맞춘 코드로 바로 해제한다(Windows 방법은 잠금 화면에서 한 번 더 확인).
      // 켜는 사이 화면이 잠겼으면 잠긴 채 둔다(켜기 자체는 끝났다).
      if (o.method === "otp" && !lockedMeanwhile) {
        await d.client.unlock({ secret: o.secret, code: o.code }, since).catch((e: unknown) => { if (!(e instanceof HubOpError && e.code === "locked")) throw e; });
      }
    },
    /** 끄기: Hub에서 "방금 다시 인증"을 확인한 뒤 UAC로 지운다. */
    async disable(): Promise<void> {
      await d.client.lockEnroll();
      await write({ kind: "clear" });
      forget();
    },
    /** 복구: UAC만으로 잠금 상태와 비밀을 지운다. 데이터는 건드리지 않는다. */
    async recover(): Promise<void> {
      await write({ kind: "clear" });
      forget();
    },
  };
}
