// 관리 잠금 상태를 두는 곳. 관리자만 쓸 수 있는 HKLM에 둔다(켜기·끄기·복구는 관리 앱이 상승해서 쓴다).
// Hub는 관리자가 아니므로 실패·성공 기록은 "만들 수만 있고 지우거나 고칠 수 없는" events 하위 키의 이름으로 남긴다.
// 권한은 켤 때 상승 스크립트가 건다(admin/src/lockElevate.ts).
import path from "node:path";
import { execFileSync } from "node:child_process";

export type LockMethod = "hello" | "otp";

export interface LockState {
  /** null = 잠금 꺼짐. */
  method: LockMethod | null;
  secretHash?: string;
  /** 설정이 있는데 값이 이상함 → 잠긴 것으로 다룬다(복구만). */
  broken?: true;
  events: string[];
}

export interface LockStore {
  /** fresh=true면 캐시를 쓰지 않는다. 읽지 못하면 던진다(부르는 쪽이 잠긴 것으로 다룬다). */
  read(fresh?: boolean): LockState;
  addEvent(name: string): void;
}

export const LOCK_ROOT = "HKLM\\SOFTWARE\\AgentUplink\\Lock";
const OFF: LockState = { method: null, events: [] };

/** `reg query <key> /s` 출력 → 상태. */
export function parseLockQuery(out: string, key: string): LockState {
  const full = key.replace(/^HKLM\\/, "HKEY_LOCAL_MACHINE\\").toLowerCase();
  let current = "";
  const values = new Map<string, string>();
  const events: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("HKEY_")) {
      current = line.trim().toLowerCase();
      if (current.startsWith(`${full}\\events\\`)) events.push(line.trim().slice(full.length + "\\events\\".length));
      continue;
    }
    const m = line.match(/^\s+(\S+)\s+REG_SZ\s+(.*)$/);
    if (m && current === full) values.set(m[1], m[2].trim());
  }
  const method = values.get("method");
  const secretHash = values.get("secretHash");
  if (method === "hello") return { method, events };
  if (method === "otp" && secretHash && /^[0-9a-f]{64}$/.test(secretHash)) return { method, secretHash, events };
  return { method: "otp", broken: true, events };
}

/**
 * 키가 정말 없는가. reg.exe는 "없음"과 "읽을 수 없음"에 같은 종료 코드 1을 주므로, 부모의 목록에 이름이 없는 것을 봐야 없다고 한다.
 * 부모도 읽지 못하면 부모가 없는지 같은 방법으로 위로 올라간다. HKLM\SOFTWARE까지 읽지 못하면 던진다(잠긴 것으로 다룬다).
 */
export function keyAbsent(key: string, query: (key: string) => string): boolean {
  const cut = key.lastIndexOf("\\");
  const parent = key.slice(0, cut);
  if (cut < 0 || !parent.includes("\\")) throw new Error("lock key unreadable");
  let out: string;
  try {
    out = query(parent);
  } catch (e) {
    if ((e as { status?: unknown }).status !== 1) throw e;
    return keyAbsent(parent, query);
  }
  const full = key.replace(/^HKLM\\/, "HKEY_LOCAL_MACHINE\\").toLowerCase();
  return !out.split(/\r?\n/).some((line) => line.trim().toLowerCase() === full);
}

const SYS32 = path.join(process.env.SystemRoot ?? "C:/Windows", "System32");
const REG = path.join(SYS32, "reg.exe");
const run = (file: string, args: string[]): string =>
  execFileSync(file, args, { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 4 * 1024 * 1024 });

export class RegistryLockStore implements LockStore {
  private key: string | null = null;

  constructor(private readonly exec: (file: string, args: string[]) => string = run) {}

  private cache: { at: number; state: LockState } | null = null;

  private userKey(): string {
    if (this.key) return this.key;
    const sid = this.exec(path.join(SYS32, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]).match(/"(S-1-[0-9-]+)"/)?.[1];
    if (!sid) throw new Error("no user SID");
    return (this.key = `${LOCK_ROOT}\\${sid}`);
  }

  read(fresh = false): LockState {
    if (process.platform !== "win32") return OFF;
    if (!fresh && this.cache && Date.now() - this.cache.at < 1000) return this.cache.state;
    const key = this.userKey();
    let state: LockState;
    try {
      state = parseLockQuery(this.exec(REG, ["query", key, "/s", "/reg:64"]), key);
    } catch (e) {
      // 종료 코드 1은 키 없음이거나 읽기 실패다. 없는 것이 확인될 때만 잠금 꺼짐, 나머지는 던진다(잠긴 것으로 다룬다).
      if ((e as { status?: unknown }).status !== 1) throw e;
      if (!keyAbsent(key, (k) => this.exec(REG, ["query", k, "/reg:64"]))) throw e;
      state = OFF;
    }
    this.cache = { at: Date.now(), state };
    return state;
  }

  addEvent(name: string): void {
    this.exec(REG, ["add", `${this.userKey()}\\events\\${name}`, "/f", "/reg:64"]);
    this.cache = null;
  }
}
