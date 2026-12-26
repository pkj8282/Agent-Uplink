// 관리 잠금(admin.key 2차 인증). 잠금이 켜져 있으면 관리 명령에 admin.key 말고도 세션 증명이 필요하다.
// 세션은 해제한 연결에 묶이고 Hub 메모리에만 있다. 확인(OTP 검사·Windows 확인 창)은 Hub가 직접 한다.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { LockMethod, LockState, LockStore } from "./lockStore.js";
import type { HelloVerifier } from "./hello.js";
import { base32Decode, isTotpSecret, matchTotp } from "./totp.js";

export const IDLE_MS = 10 * 60 * 1000;
export const FRESH_MS = 2 * 60 * 1000;
export const FREE_FAILS = 4;
export const MAX_FAILS = 10;
const BASE_WAIT_MS = 30_000;

export type LockCode =
  | "locked" | "reauth_required" | "lock_off" | "lock_recovery_only" | "lock_wait" | "lock_code_wrong" | "lock_code_used"
  | "lock_secret_mismatch" | "lock_busy" | "lock_hello_canceled" | "lock_hello_unavailable" | "lock_hello_failed" | "lock_store_failed";

export type LockReply = { ok: true; session?: string } | { ok: false; code: LockCode; retryAt?: number };

export interface LockProof {
  secret?: unknown;
  code?: unknown;
  hwnd?: unknown;
}

/** 명령마다 필요한 증명. open = admin.key만, session = 해제한 세션, fresh = 방금 다시 인증한 세션. */
export type Gate = "open" | "session" | "fresh";

const STATUS_OPS = new Set(["admin_conn_status", "admin_conn_s1_status", "admin_conn_mesh_status", "admin_conn_storage_status"]);

export function gateFor(q: { op: string; patch?: unknown }): Gate {
  if (q.op === "admin_lock_status" || q.op === "admin_unlock") return "open";
  if (q.op === "admin_set_config") {
    const keys = q.patch && typeof q.patch === "object" ? Object.keys(q.patch) : [];
    return keys.length === 1 && keys[0] === "language" ? "open" : "fresh";
  }
  if (q.op === "admin_empty_trash" || q.op.startsWith("admin_lock_")) return "fresh";
  if (q.op.startsWith("admin_conn_")) return STATUS_OPS.has(q.op) ? "session" : "fresh";
  return "session";
}

export const secretHashOf = (secret: string): string => createHash("sha256").update(secret, "utf8").digest("hex");
const okMac = (secret: string, at: number, step: number): string => createHmac("sha256", base32Decode(secret)).update(`ok|${at}|${step}`).digest("hex");

/** 기록(키 이름)에서 마지막 진짜 성공 뒤의 실패들과 이미 쓴 OTP 칸. 성공은 비밀을 아는 쪽만 만들 수 있다. */
export function readEvents(events: string[], secret: string): { fails: number[]; lastStep: number } {
  let lastOk = 0, lastStep = 0;
  const fails: number[] = [];
  for (const e of events) {
    const ok = e.match(/^ok-(\d{1,15})-(\d{1,12})-([0-9a-f]{64})$/);
    if (ok) {
      const at = Number(ok[1]), step = Number(ok[2]);
      if (!timingSafeEqual(Buffer.from(okMac(secret, at, step), "hex"), Buffer.from(ok[3], "hex"))) continue;
      lastOk = Math.max(lastOk, at);
      lastStep = Math.max(lastStep, step);
      continue;
    }
    const f = e.match(/^f-(\d{1,15})-[0-9a-f]+$/);
    if (f) fails.push(Number(f[1]));
  }
  return { fails: fails.filter((at) => at > lastOk), lastStep };
}

interface Session {
  owner: object;
  /** 만든 때의 잠금 설정 — 바뀌면 세션을 버린다. */
  config: string;
  touched: number;
  freshUntil: number;
}

const configOf = (s: LockState): string => `${s.method}|${s.secretHash ?? ""}`;

export class LockManager {
  private sessions = new Map<string, Session>();
  private prompting = false;

  constructor(private readonly store: LockStore, private readonly hello: HelloVerifier, private readonly now: () => number = Date.now) {}

  /** 읽지 못하면 잠긴 것으로 본다. */
  state(fresh = false): LockState {
    try {
      return this.store.read(fresh);
    } catch {
      return { method: "otp", broken: true, events: [] };
    }
  }

  private session(id: unknown, state: LockState): Session | null {
    if (typeof id !== "string") return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.config !== configOf(state) || this.now() - s.touched > IDLE_MS) {
      this.sessions.delete(id);
      return null;
    }
    return s;
  }

  check(sessionId: unknown, gate: Gate): "ok" | "locked" | "reauth_required" {
    if (gate === "open") return "ok";
    const state = this.state();
    if (!state.method) return "ok";
    const s = this.session(sessionId, state);
    if (!s) return "locked";
    if (gate === "fresh" && this.now() >= s.freshUntil) return "reauth_required";
    return "ok";
  }

  status(sessionId: unknown): { method: LockMethod | null; broken: boolean; unlocked: boolean } {
    const state = this.state(true);
    return { method: state.method, broken: state.broken === true, unlocked: !!state.method && !!this.session(sessionId, state) };
  }

  /** 사람이 쓰는 동안 앱이 부른다 — 10분 동안 없으면 세션이 끝난다. */
  touch(sessionId: unknown): void {
    const s = this.session(sessionId, this.state());
    if (s) s.touched = this.now();
  }

  relock(sessionId: unknown): void {
    if (typeof sessionId === "string") this.sessions.delete(sessionId);
  }

  dropOwner(owner: object): void {
    for (const [id, s] of this.sessions) if (s.owner === owner) this.sessions.delete(id);
  }

  /** 지금 설정된 수단으로 확인한다. */
  private async verify(state: LockState, proof: LockProof, message: string): Promise<LockReply> {
    if (state.broken) return { ok: false, code: "lock_recovery_only" };
    if (state.method === "hello") return this.askHello(proof.hwnd, message);

    const { secret, code } = proof;
    if (!isTotpSecret(secret) || secretHashOf(secret) !== state.secretHash) return { ok: false, code: "lock_secret_mismatch" };
    const now = this.now();
    const { fails, lastStep } = readEvents(state.events, secret);
    if (fails.length > MAX_FAILS) return { ok: false, code: "lock_recovery_only" };
    if (fails.length > FREE_FAILS) {
      const retryAt = Math.max(...fails) + BASE_WAIT_MS * 2 ** (fails.length - FREE_FAILS - 1);
      if (now < retryAt) return { ok: false, code: "lock_wait", retryAt };
    }
    const step = typeof code === "string" ? matchTotp(base32Decode(secret), code, now) : null;
    if (step !== null && step <= lastStep) return { ok: false, code: "lock_code_used" };
    try {
      if (step === null) {
        this.store.addEvent(`f-${now}-${randomBytes(4).toString("hex")}`);
        return { ok: false, code: fails.length + 1 > MAX_FAILS ? "lock_recovery_only" : "lock_code_wrong" };
      }
      this.store.addEvent(`ok-${now}-${step}-${okMac(secret, now, step)}`);
    } catch {
      return { ok: false, code: "lock_store_failed" };
    }
    return { ok: true };
  }

  /** Windows 확인 창(한 번에 하나). 실패 제한은 Windows가 한다. */
  async askHello(hwnd: unknown, message: string): Promise<LockReply> {
    if (this.prompting) return { ok: false, code: "lock_busy" };
    this.prompting = true;
    try {
      const r = await this.hello(typeof hwnd === "string" && /^\d{1,19}$/.test(hwnd) ? hwnd : "0", message);
      return r === "verified" ? { ok: true } : { ok: false, code: `lock_hello_${r}` };
    } finally {
      this.prompting = false;
    }
  }

  async unlock(owner: object, proof: LockProof, message: string): Promise<LockReply> {
    const state = this.state(true);
    if (!state.method) return { ok: false, code: "lock_off" };
    const r = await this.verify(state, proof, message);
    if (!r.ok) return r;
    const id = randomBytes(32).toString("hex");
    this.sessions.set(id, { owner, config: configOf(state), touched: this.now(), freshUntil: 0 });
    return { ok: true, session: id };
  }

  async reauth(sessionId: unknown, proof: LockProof, message: string): Promise<LockReply> {
    const state = this.state(true);
    if (!state.method) return { ok: false, code: "lock_off" };
    if (!this.session(sessionId, state)) return { ok: false, code: "locked" };
    const r = await this.verify(state, proof, message);
    if (!r.ok) return r;
    const s = this.session(sessionId, this.state());
    if (!s) return { ok: false, code: "locked" };
    s.touched = this.now();
    s.freshUntil = this.now() + FRESH_MS;
    return { ok: true };
  }
}
