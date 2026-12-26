import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { encodeFrame, FrameDecoder } from "./framing.js";
import { newNonce, isNonce, clientProof, hubProof, proofEquals, readClientKeyFile, isViewerUrl } from "./auth.js";
import type { MeshCaseChoice, MeshCommand, RestoreInput, BackupCandidate, RestoreResult, MembershipSyncResult } from "./types.js";
import type { AdminConfig, ConfigPatch, ConnProfile, ConnStatus, IpcResult, StorageInput, SupabaseInput, VerifyResult, Space1CreateInput, Space1JoinInput, NameConflict, RestoreReport, Snapshot, ReadQuery, ReadResult, WikiRead, WikiReply } from "./types.js";
import { effectiveLang, type Lang } from "./i18n.js";
import { readLanguageFile } from "./langFile.js";
import { adminMsg, LEGACY_UNKNOWN_OP, type AdminKey } from "./messages.js";

const HUB_MAGIC = "agent-uplink";
const HUB_PROTOCOL_VERSION = 3;
export function hubDownMessage(lang: Lang): string {
  return adminMsg(lang, "hub_down");
}

export class HubNotRunningError extends Error {
  constructor(lang: Lang) {
    super(hubDownMessage(lang));
    this.name = "HubNotRunningError";
  }
}

export interface AdminTarget {
  port: number;
  keyPath: string;
  /** client.key 경로(v3 핸드셰이크). 생략하면 admin.key와 같은 폴더의 client.key. */
  clientKeyPath?: string;
  /** 데이터 폴더(언어 설정 config.json). 생략하면 client.key가 있는 폴더. */
  dataDir?: string;
}

/** Hub(hub/options.ts)와 같은 env 규칙으로 접속 포트와 admin.key 경로를 정한다. */
export function resolveAdminTarget(env: NodeJS.ProcessEnv): AdminTarget {
  const base = env.UPLINK_DATA_DIR ?? path.join(env.PROGRAMDATA ?? ".", "AgentUplink");
  return { port: Number(env.UPLINK_TCP_PORT ?? 47800), keyPath: path.join(base, "admin.key"), clientKeyPath: path.join(base, "client.key"), dataDir: base };
}

export interface AdminClientOptions extends AdminTarget {
  /** 응답 1건 대기 한도(ms). 기본 5000. */
  timeoutMs?: number;
  /** hello 응답 대기 한도(ms). 기본 15000 — Hub는 보안 준비(권한 잠금·소유자 검사)가 끝난 뒤에야 hello에 답한다. */
  helloTimeoutMs?: number;
  /** 접속 대상 호스트. 기본 127.0.0.1(Hub는 로컬 전용). */
  host?: string;
  /** 연결 수립 대기 한도(ms). 기본 10000 — Windows 루프백 거부(~2초)보다 길게. */
  connectTimeoutMs?: number;
}

type Reply = { ok: boolean; id: number; error?: string; [k: string]: any };
export interface LockProof { secret?: string; code?: string; hwnd?: string }

/** 연결이 응답 전에 끊김(어느 단계인지는 호출자가 메시지로 구분한다). */
class DisconnectedError extends Error {}

/** 응답 대기 시간 초과(op 단계면 Hub에서 이미 처리됐을 수 있다). */
class TimeoutError extends Error {}

/** 인증까지 마친 뒤 op의 답을 못 받음(끊김·시간 초과). 읽기는 '적용됐는지 확인' 대신 읽기 안내를 쓴다. */
class NoReplyError extends Error {}

/** Hub가 op를 거부했다(code가 있으면 관리 앱이 문구로 바꾼다). */
export class HubOpError extends Error {
  constructor(message: string, readonly code?: string, readonly conflicts?: NameConflict[], readonly retryAt?: number) {
    super(message);
    this.name = "HubOpError";
  }
}

/** 성공은 {ok,data}, 실패는 {ok:false,error,hubDown,code?}로 감싼다(IPC로 Error 객체를 넘기지 않기 위해). */
export async function toResult<T>(fn: () => Promise<T>): Promise<IpcResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    const base = { ok: false as const, error: (e as Error).message, hubDown: e instanceof HubNotRunningError };
    if (e instanceof HubOpError) {
      return { ...base, ...(e.code ? { code: e.code } : {}), ...(e.conflicts ? { conflicts: e.conflicts } : {}), ...(e.retryAt ? { retryAt: e.retryAt } : {}) };
    }
    return base;
  }
}

/** Hub admin op 클라이언트. 호출마다 새 연결(접속→hello 검증→op 1회→종료)이라 Hub 재시작에도 상태가 남지 않는다. */
/** GitHub·Supabase를 여러 번 오가는 작업(백업 찾기·되살리기·검증·올리기)과 다른 PC에 붙는 작업은 기본 5초로는 모자란다. */
const STORAGE_OPS = new Set(["admin_conn_storage_restore_scan", "admin_conn_storage_restore", "admin_conn_storage_verify", "admin_conn_storage_upload_now", "admin_conn_storage_set"]);
const REMOTE_OPS = new Set(["admin_conn_join", "admin_conn_mesh_join", "admin_conn_s1_create", "admin_conn_s1_join"]);
/** 사람이 Windows 확인 창에 답할 시간이 필요한 작업(Hub는 110초까지 기다린다). */
const PROMPT_OPS = new Set(["admin_unlock", "admin_reauth", "admin_lock_enroll_check"]);

/** 읽기만 하는 op: 답을 못 받아도 '적용됐는지 확인'이 아니라 읽기 안내. */
const READ_OPS = new Set(["admin_wiki", "admin_read", "admin_snapshot", "admin_conn_status"]);

/** 작업별 응답 대기 한도(ms). 기본값보다 줄이지는 않는다. */
export function opTimeoutMs(op: string, base: number): number {
  if (STORAGE_OPS.has(op)) return Math.max(base, 180_000);
  if (REMOTE_OPS.has(op)) return Math.max(base, 60_000);
  if (PROMPT_OPS.has(op)) return Math.max(base, 140_000);
  return base;
}

export class AdminClient {
  private readonly port: number;
  private readonly keyPath: string;
  private readonly clientKeyPath: string;
  private readonly timeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly host: string;
  private readonly connectTimeoutMs: number;
  private readonly dataDir: string;
  /** 관리 잠금 세션. 메모리에만 두고, 해제한 연결을 열어 두는 동안만 산다. */
  private session: string | null = null;
  private sessionConn: Connection | null = null;

  constructor(opts: AdminClientOptions) {
    this.port = opts.port;
    this.keyPath = opts.keyPath;
    this.clientKeyPath = opts.clientKeyPath ?? path.join(path.dirname(opts.keyPath), "client.key");
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.helloTimeoutMs = opts.helloTimeoutMs ?? 15000;
    this.host = opts.host ?? "127.0.0.1";
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 10000;
    this.dataDir = opts.dataDir ?? path.dirname(this.clientKeyPath);
  }

  /** 표시 언어: 매번 데이터 폴더 config.json을 읽는다(언어를 바꾸면 다음 호출부터). */
  lang(): Lang {
    return effectiveLang(readLanguageFile(this.dataDir));
  }

  private fail(key: AdminKey, params?: object): Error {
    return new Error(adminMsg(this.lang(), key, params));
  }

  /** withTrash=false: 휴지통 목록을 빼고 받는다(새 UI가 휴지통 화면을 안 볼 때 — 항목마다 파일을 읽는 비용을 아낀다). */
  async snapshot(opts: { withTrash?: boolean } = {}): Promise<Snapshot> {
    const r = await this.call("admin_snapshot", opts.withTrash === false ? { withTrash: false } : {});
    return {
      config: r.config,
      servers: r.snapshotServers ?? [],
      accounts: r.snapshotAccounts ?? [],
      dms: r.snapshotDms ?? [],
      trash: r.trash, // 없으면 undefined(구버전 Hub 또는 일부러 뺌) — 빈 목록과 구분한다
      ...(r.trashOmitted ? { trashOmitted: true as const } : {}),
      findings: r.securityFindings, // 〃(v2.1.2 이전 Hub)
      saveBlocked: r.saveBlocked, // 〃(v3.0 이전 Hub)
      memberships: r.memberships, // 〃(v3.1.1 이전 Hub)
      membershipHistory: r.membershipHistory,
      membershipAccounts: r.membershipAccounts,
      userDmUnread: r.userDmUnread, // 〃(사용자 DM 3단계 이전 Hub)
      aiDeletes: r.aiDeletes, // 〃(item 12 이전 Hub)
    };
  }

  /** 서버 참가자 종합 리스트를 실제와 맞춘다(v3.1.1). */
  async syncMemberships(): Promise<MembershipSyncResult> {
    const r = await this.call("admin_sync_memberships", {});
    return { removedServers: r.removedServers ?? 0, removedMembers: r.removedMembers ?? 0, addedServers: r.addedServers ?? 0, repaired: r.repaired ?? 0 };
  }

  async restoreTrash(id: string, confirmRename: boolean): Promise<RestoreReport> {
    return (await this.call("admin_restore_trash", { trashId: id, confirmRename })).restored;
  }

  async emptyTrash(): Promise<{ removed: number }> {
    return { removed: (await this.call("admin_empty_trash", {})).removed };
  }

  async setConfig(patch: ConfigPatch): Promise<AdminConfig> {
    return (await this.call("admin_set_config", { patch })).config;
  }

  async deleteChannel(channelId: string): Promise<void> { await this.call("admin_delete_channel", { channelId }); }
  async deleteServer(serverId: string): Promise<void> { await this.call("admin_delete_server", { serverId }); }
  async deleteAccount(uuid: string): Promise<void> { await this.call("admin_delete_account", { uuid }); }
  async deleteDm(channelId: string): Promise<void> { await this.call("admin_delete_dm", { channelId }); }

  /** 채팅 2단계: 이 PC의 사람이 쓴 글. Hub가 사람 표시를 붙인다. */
  async send(channelId: string, text: string, urgent = false): Promise<{ seq: number }> {
    return { seq: (await this.call("admin_send", { channelId, text, ...(urgent ? { urgent: true } : {}) })).seq as number };
  }
  async openDm(uuid: string): Promise<{ channelId: string }> {
    return { channelId: (await this.call("admin_open_dm", { uuid })).channelId as string };
  }
  async markRead(channelId: string, seq: number): Promise<void> { await this.call("admin_mark_read", { channelId, seq }); }
  async raise(channelId: string, seq: number): Promise<{ seq: number }> {
    return { seq: (await this.call("admin_raise", { channelId, seq })).seq as number };
  }

  /** 채팅 3단계: 사람 글 고치기·지우기. 돌려주는 seq는 AI에게 간 알림 글의 번호. */
  async editMessage(channelId: string, seq: number, text: string): Promise<{ seq: number }> {
    return { seq: (await this.call("admin_edit", { channelId, seq, text })).seq as number };
  }
  async deleteMessage(channelId: string, seq: number): Promise<{ seq: number }> {
    return { seq: (await this.call("admin_delete_message", { channelId, seq })).seq as number };
  }

  /** 새 UI 채팅: 대화 하나의 글(보기만). after가 있으면 그 뒤 새 글, 없으면 before 앞의 마지막 limit개. */
  async read(o: ReadQuery): Promise<ReadResult> {
    const r = await this.call("admin_read", { channelId: o.channelId, ...(o.before !== undefined ? { before: o.before } : {}), ...(o.after !== undefined ? { after: o.after } : {}), ...(o.limit !== undefined ? { limit: o.limit } : {}) });
    return { messages: (r.messages ?? []) as ReadResult["messages"], more: r.more === true };
  }

  /** 새 UI의 Wiki 화면(보기만): 둘러보기·찾기·글 읽기. */
  async wiki(read: WikiRead, args: Record<string, unknown>): Promise<WikiReply> {
    try {
      return (await this.call("admin_wiki", { read, args })).wiki as WikiReply;
    } catch (e) {
      // admin_wiki는 없지만 뷰어의 Wiki는 있는 Hub(3.3.x): 브라우저 뷰어가 읽는 길로 읽는다
      if (!(e instanceof HubOpError) || e.code !== "old_hub_no_op") throw e;
      return this.wikiViaViewer(read, args, e);
    }
  }

  /** 뷰어 세션은 하나를 돌려 쓴다 — Hub가 갖는 수가 정해져 있어, 요청마다 만들면 열어 둔 브라우저 뷰어가 밀려난다. */
  private viewerSession: Promise<{ origin: string; id: string }> | null = null;

  private async openViewerSession(old: HubOpError): Promise<{ origin: string; id: string }> {
    // 세션은 인증한 Hub 연결이 살아 있는 동안만 쓴다 — Hub가 끝난 뒤 그 포트를 잡은 다른 프로세스에 보내지 않게.
    // 티켓보다 먼저 연다: 그 사이에 Hub가 바뀌면 이 연결이 끊겨 세션을 버린다.
    const held = await this.hold();
    void held.closed.then(() => { if (this.viewerHold === held) { this.viewerSession = null; this.viewerHold = null; } });
    this.viewerHold?.close();
    this.viewerHold = held;
    const url = await this.viewerTicket();
    if (!isViewerUrl(url)) throw old;
    const u = new URL(url);
    const res = await this.viewerGet(`${u.origin}/session?t=${u.hash.slice(3, 67)}`);
    if (!res.ok) throw this.viewerRefused();
    return { origin: u.origin, id: (await this.viewerBody<{ session: string }>(res)).session };
  }

  private viewerHold: { close(): void } | null = null;
  /** 뷰어는 있는데 이 앱의 요청을 받지 않는다 — Hub가 오래된 것이 아니다. */
  private viewerRefused(): HubOpError {
    return new HubOpError(adminMsg(this.lang(), "viewer_refused"), "viewer_refused");
  }
  /** 뷰어 요청과 답 읽기. fetch의 내부 오류(영어)는 화면에 내보내지 않는다. */
  private async viewerGet(url: string): Promise<Response> {
    try {
      return await fetch(url, { redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      throw new NoReplyError();
    }
  }
  private async viewerBody<T>(res: Response): Promise<T> {
    try {
      return (await res.json()) as T;
    } catch {
      throw new NoReplyError();
    }
  }

  private async wikiViaViewer(read: WikiRead, args: Record<string, unknown>, old: HubOpError, retry = true): Promise<WikiReply> {
    const pending = (this.viewerSession ??= this.openViewerSession(old));
    const drop = () => { if (this.viewerSession === pending) this.viewerSession = null; };
    let res: Response;
    let body: { error?: string; code?: string } = {};
    try {
      const s = await pending;
      res = await this.viewerGet(`${s.origin}/wiki?${new URLSearchParams({ s: s.id, op: read, q: JSON.stringify(args) })}`);
      if (res.status !== 401 && res.status !== 404) body = await this.viewerBody(res);
    } catch (e) {
      drop();
      // Hub가 알려 준 이유(뷰어 꺼짐 등)와 'Hub 미실행'은 그대로 전한다
      if (e instanceof HubOpError || e instanceof HubNotRunningError) throw e;
      if (retry) return this.wikiViaViewer(read, args, old, false); // Hub가 다시 켜지며 포트가 바뀐 경우
      throw e instanceof NoReplyError ? this.fail("read_no_reply") : e;
    }
    if (res.status === 401) { // Hub가 다시 켜졌거나 세션이 밀려났다
      drop();
      if (retry) return this.wikiViaViewer(read, args, old, false);
      throw this.viewerRefused();
    }
    if (res.status === 404) throw old; // 뷰어에도 Wiki가 없다(꺼짐·더 옛 Hub)
    if (!res.ok) throw new HubOpError(body.error ?? adminMsg(this.lang(), "op_failed", { op: "admin_wiki" }), body.code);
    return body as unknown as WikiReply;
  }

  // ───── 통신(v3.0) ─────
  async connStatus(): Promise<ConnStatus> {
    const r = await this.call("admin_conn_status", {});
    return { server: r.server ?? null, members: r.members ?? [], joined: r.joined ?? [], userName: r.userName ?? null, comms: r.comms ?? [], events: r.events ?? [], storage: r.storage ?? null, spaces1: r.spaces1 ?? [], mesh: r.mesh ?? null, ...(Array.isArray(r.remoteAccounts) ? { remoteAccounts: r.remoteAccounts } : {}) };
  }
  async connSetUser(name: string): Promise<string> { return (await this.call("admin_conn_set_user", { name })).name; }
  async connEnableServer(o: { port: number; bindHost?: string; profile: ConnProfile; spaceName: string; burnOnJoin: boolean }): Promise<number> {
    return (await this.call("admin_conn_enable_server", o)).port;
  }
  async connDisableServer(): Promise<void> { await this.call("admin_conn_disable_server", {}); }
  async connCreateServer(name: string): Promise<string> { return (await this.call("admin_conn_create_server", { name })).serverId; }
  async connCreateChannel(serverId: string, name: string): Promise<string> { return (await this.call("admin_conn_create_channel", { serverId, name })).channelId; }
  async connSetShared(serverIds: string[]): Promise<void> { await this.call("admin_conn_set_shared", { serverIds }); }
  /** ipWarning: 직접 연결 초대 — 참여자에게 이 PC의 주소(공인 IP면 지역·통신사)가 보인다는 경고를 띄워야 함. */
  async connCreateInvite(label: string, host: string, expiresInMs: number): Promise<{ code: string; ipWarning: boolean }> {
    const r = await this.call("admin_conn_create_invite", { label, host, expiresInMs });
    return { code: r.code, ipWarning: r.ipWarning === true };
  }
  async connJoin(code: string): Promise<string> { return (await this.call("admin_conn_join", { code })).spaceId; }
  async connRevoke(memberId: string): Promise<void> { await this.call("admin_conn_revoke", { memberId }); }
  /** 저장소 연결. 토큰은 Hub로만 보내고 여기서 기억하지 않는다. 복구 키는 이 응답에서만 온다. */
  async connStorageSet(o: StorageInput): Promise<{ recoveryKey: string }> {
    return { recoveryKey: (await this.call("admin_conn_storage_set", { kind: "github", repo: o.repo, ghToken: o.token, intervalMin: o.intervalMin })).recoveryKey };
  }
  /** Supabase 연결. secret key는 Hub로만 보내고 여기서 기억하지 않는다. */
  async connStorageSetSupabase(o: SupabaseInput): Promise<{ recoveryKey: string }> {
    return { recoveryKey: (await this.call("admin_conn_storage_set", { kind: "supabase", url: o.url, key: o.key, bucket: o.bucket, intervalMin: o.intervalMin })).recoveryKey };
  }
  // ───── 다른 PC 백업 가져오기 ─────
  async connRestoreScan(o: RestoreInput): Promise<BackupCandidate[]> { return (await this.call("admin_conn_storage_restore_scan", { ...o })).candidates; }
  async connRestore(o: RestoreInput & { spaceId: string; hubId: string }): Promise<RestoreResult> {
    const r = await this.call("admin_conn_storage_restore", { ...o });
    const head = r.head === "ok" || r.head === "behind" || r.head === "missing" ? r.head : undefined;
    return { serverId: r.serverId, channelCount: r.channelCount, messageCount: r.messageCount, breaks: r.breaks ?? [], bad: r.bad ?? [], ...(head ? { head } : {}) };
  }

  // ───── 서버 연결(방식 3) ─────
  async connMeshInvite(label: string, host: string, expiresInMs: number): Promise<{ code: string; ipWarning: boolean }> {
    const r = await this.call("admin_conn_mesh_invite", { label, host, expiresInMs });
    return { code: r.code, ipWarning: r.ipWarning === true };
  }
  async connMeshJoin(code: string): Promise<string> { return (await this.call("admin_conn_mesh_join", { code })).spaceId; }
  async connMeshRemove(spaceId: string): Promise<void> { await this.call("admin_conn_mesh_remove", { spaceId }); }
  async connMeshSetShared(serverIds: string[]): Promise<void> { await this.call("admin_conn_mesh_set_shared", { serverIds }); }
  async connMeshSetCase(choice: MeshCaseChoice): Promise<void> { await this.call("admin_conn_mesh_set_case", { choice }); }
  async connMeshCoordinator(on: boolean): Promise<void> { await this.call("admin_conn_mesh_coordinator", { on }); }
  async connMeshAccept(spaceId: string | null): Promise<void> { await this.call("admin_conn_mesh_accept", { spaceId }); }
  async connMeshServerAccept(origin: string): Promise<void> { await this.call("admin_conn_mesh_server_accept", { origin }); }
  async connMeshServerReject(origin: string): Promise<void> { await this.call("admin_conn_mesh_server_reject", { origin }); }
  async connMeshVerifyCreate(label: string): Promise<string> { return (await this.call("admin_conn_mesh_verify_create", { label })).code; }
  async connMeshVerifyRegister(code: string): Promise<void> { await this.call("admin_conn_mesh_verify_register", { code }); }
  async connMeshVerifyDelete(kind: "managed" | "held", cid: string): Promise<void> { await this.call("admin_conn_mesh_verify_delete", { kind, cid }); }
  async connMeshCommand(cmd: MeshCommand): Promise<void> { await this.call("admin_conn_mesh_command", { cmd }); }

  // ───── 공간(방식 1) ─────
  async connS1Create(o: Space1CreateInput): Promise<string> { return (await this.call("admin_conn_s1_create", { ...o })).spaceId; }
  async connS1Invite(spaceId: string, label: string, expiresInMs: number): Promise<string> { return (await this.call("admin_conn_s1_invite", { spaceId, label, expiresInMs })).code; }
  async connS1Join(o: Space1JoinInput): Promise<string> { return (await this.call("admin_conn_s1_join", { ...o })).spaceId; }
  async connS1Revoke(spaceId: string, hubId: string): Promise<void> { await this.call("admin_conn_s1_revoke", { spaceId, hubId }); }
  async connS1SyncNow(spaceId: string): Promise<void> { await this.call("admin_conn_s1_sync_now", { spaceId }); }
  async connS1Leave(spaceId: string): Promise<void> { await this.call("admin_conn_s1_leave", { spaceId }); }
  async connStorageUploadNow(): Promise<{ fragments: number; messages: number }> {
    const r = await this.call("admin_conn_storage_upload_now", {});
    return { fragments: r.fragments, messages: r.messages };
  }
  async connStorageVerify(): Promise<VerifyResult> {
    const r = await this.call("admin_conn_storage_verify", {});
    return { fragments: r.fragments, messages: r.messages, breaks: r.breaks ?? [], missing: r.missing ?? [], bad: r.bad ?? [] };
  }
  async connStorageClear(): Promise<void> { await this.call("admin_conn_storage_clear", {}); }
  async connStoragePruneSet(o: { enabled: boolean; days: number }): Promise<void> { await this.call("admin_conn_storage_prune_set", o); }
  async connDeleteServer(serverId: string): Promise<void> { await this.call("admin_conn_delete_server", { serverId }); }
  async connDeleteChannel(channelId: string): Promise<void> { await this.call("admin_conn_delete_channel", { channelId }); }

  /** 뷰어를 열 1회용 티켓 URL. "wiki" = Wiki 화면에서 시작(Wiki가 꺼졌거나 구버전 Hub면 로그 화면). */
  async viewerTicket(page?: "wiki"): Promise<string> {
    return (await this.call("viewer_ticket", page ? { page } : {})).url;
  }

  /**
   * 대기 연결(v3.1): Hub 증명·인증까지 마친 연결 하나를 op 없이 열어 둔다. Hub는 연결이 하나라도 있으면
   * 유휴 종료를 세지 않으므로, 관리 앱 창이 열린 동안 Hub가 꺼지지 않는다. closed는 Hub가 끊었을 때도 풀린다.
   */
  async hold(): Promise<{ close(): void; closed: Promise<void> }> {
    const conn = await this.open();
    return { close: () => conn.close(), closed: conn.closed };
  }

  private async call(op: string, params: object): Promise<Reply> {
    const conn = await this.open();
    try {
      return await this.exchange(conn, op, params);
    } finally {
      conn.close();
    }
  }

  private async exchange(conn: Connection, op: string, params: object): Promise<Reply> {
    const session = this.session ? { session: this.session } : {};
    const r = await conn.request(op, { token: this.readToken(), ...session, ...params }, opTimeoutMs(op, this.timeoutMs)).catch((e: unknown) => {
      if (READ_OPS.has(op) && (e instanceof DisconnectedError || e instanceof TimeoutError)) throw new NoReplyError(adminMsg(this.lang(), "read_no_reply"));
      if (e instanceof DisconnectedError) throw new NoReplyError(adminMsg(this.lang(), "op_dropped"));
      if (e instanceof TimeoutError) throw new NoReplyError(adminMsg(this.lang(), "op_timeout", { detail: e.message }));
      throw e;
    });
    if (!r.ok) {
      if (r.code === "unknown_op" || (r.code === undefined && r.error === LEGACY_UNKNOWN_OP)) throw new HubOpError(adminMsg(this.lang(), "old_hub_no_op"), "old_hub_no_op"); // 문장 비교는 code 없는 구버전 Hub만
      throw new HubOpError(r.error ?? adminMsg(this.lang(), "op_failed", { op }), r.code, r.conflicts, r.retryAt);
    }
    return r;
  }

  // ───── 관리 잠금 ─────
  async lockStatus(): Promise<{ method: "hello" | "otp" | null; broken: boolean; unlocked: boolean }> {
    return (await this.call("admin_lock_status", {})).lock;
  }

  /** 해제. 성공하면 그 연결을 열어 둔다(끊기면 Hub가 세션을 버린다). since = 사람이 해제를 시작한 때의 lockEpoch. */
  async unlock(proof: LockProof, since = this.epoch): Promise<void> {
    const conn = await this.open();
    let kept = false;
    try {
      const session = (await this.exchange(conn, "admin_unlock", proof)).session as string;
      if (since !== this.epoch) throw new HubOpError(adminMsg(this.lang(), "lk_locked_abort"), "locked"); // 기다리는 사이 잠갔다
      this.dropSession();
      this.session = session;
      this.sessionConn = conn;
      kept = true;
      void conn.closed.then(() => { if (this.sessionConn === conn) { this.session = null; this.sessionConn = null; } });
    } finally {
      if (!kept) conn.close();
    }
  }

  async reauth(proof: LockProof): Promise<void> { await this.call("admin_reauth", proof); }
  async touch(): Promise<void> { if (this.session) await this.call("admin_touch", {}); }
  get hasSession(): boolean { return this.session !== null; }
  private epoch = 0;
  /** 잠글 때마다 오른다. 기다리는 동안 잠갔는지 볼 때 쓴다. */
  get lockEpoch(): number { return this.epoch; }

  /** 잠근다: 세션을 버리고 연결을 끊는다(Hub도 함께 버린다). */
  dropSession(): void {
    this.epoch++;
    const conn = this.sessionConn;
    this.session = null;
    this.sessionConn = null;
    conn?.close();
  }

  async lockEnroll(): Promise<string> { return (await this.call("admin_lock_enroll", {})).secret as string; }
  async lockEnrollCheck(o: { method: "hello" | "otp" } & LockProof): Promise<void> { await this.call("admin_lock_enroll_check", o); }

  /** 접속 → hello 검증 → Hub 증명 확인(v3 핸드셰이크)까지. 실패하면 연결을 닫는다. */
  private async open(): Promise<Connection> {
    const conn = await this.connect();
    try {
      const hello = await conn.request("hello", {}, this.helloTimeoutMs).catch((e: unknown) => {
        if (e instanceof DisconnectedError) {
          throw this.fail("hello_dropped", { port: this.port });
        }
        if (e instanceof TimeoutError) throw this.fail("hello_timeout", { detail: e.message });
        throw e;
      });
      if (!hello.ok && hello.code === "secure_setup_failed") throw this.fail("hub_cannot_start", { detail: hello.error ?? "" });
      if (hello.magic !== HUB_MAGIC) throw this.fail("not_a_hub", { port: this.port });
      if (hello.version !== HUB_PROTOCOL_VERSION) {
        if (hello.version === 2) throw this.fail("old_protocol_hub");
        throw this.fail("version_mismatch", { port: this.port, hub: hello.version, mine: HUB_PROTOCOL_VERSION });
      }
      await this.authenticate(conn, hello.nonce);
      return conn;
    } catch (e) {
      conn.close();
      throw e;
    }
  }

  /** v3 핸드셰이크. Hub 증명을 확인하기 전에는 admin 토큰을 보내지 않는다(가짜 Hub에 새지 않게). */
  private async authenticate(conn: Connection, hubNonce: unknown): Promise<void> {
    const notOurs = adminMsg(this.lang(), "not_our_hub", { port: this.port });
    // v3 Hub는 키를 만든 뒤에야 hello에 답한다 → 답했는데 이 폴더에 키가 없으면 이 데이터 폴더의 Hub가 아니다.
    if (!fs.existsSync(this.clientKeyPath)) throw new Error(notOurs);
    const key = readClientKeyFile(this.clientKeyPath, this.lang());
    if (!isNonce(hubNonce)) throw new Error(notOurs);
    const nonce = newNonce();
    const r = await conn.request("auth", { nonce, proof: clientProof(key, hubNonce, nonce) }).catch(() => {
      throw this.fail("auth_dropped");
    });
    if (!r.ok || !proofEquals(hubProof(key, hubNonce, nonce), r.proof)) throw new Error(notOurs);
  }

  /** 매 호출 다시 읽는다(Hub가 키를 재생성했을 수 있음). */
  private readToken(): string {
    let token: string;
    try {
      token = fs.readFileSync(this.keyPath, "utf8").trim();
    } catch {
      throw this.fail("admin_key_unreadable", { file: this.keyPath });
    }
    if (!token) throw this.fail("admin_key_empty", { file: this.keyPath });
    return token;
  }

  // 보통은 listen 중이면 수락, 아니면 OS가 거부(Windows는 ~2초)하지만, 보안 제품 등이 SYN을 버리면 무한 대기하므로 상한을 둔다.
  private connect(): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.port, this.host);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(this.fail("connect_timeout", { port: this.port, ms: this.connectTimeoutMs }));
      }, this.connectTimeoutMs);
      sock.once("connect", () => { clearTimeout(timer); resolve(new Connection(sock, this.timeoutMs, () => this.lang())); });
      sock.once("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(e.code === "ECONNREFUSED" ? new HubNotRunningError(this.lang()) : this.fail("connect_failed", { detail: e.message }));
      });
    });
  }
}

interface Pending {
  resolve: (r: Reply) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>; // lib DOM + @types/node 동시 사용 → NodeJS.Timeout 고정 금지
}

/** 연결 1개 위의 요청/응답 상관(id) 처리. */
class Connection {
  private dec = new FrameDecoder();
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** 연결이 닫히면(어느 쪽이든) 풀린다. */
  readonly closed: Promise<void>;

  constructor(private readonly sock: net.Socket, private readonly timeoutMs: number, private readonly lang: () => Lang) {
    this.closed = new Promise((res) => sock.once("close", () => res()));
    sock.on("data", (chunk) => this.dec.push(chunk, (r: Reply | null) => {
      if (!r || typeof r !== "object") return; // 객체가 아닌 프레임(null 등)은 무시
      const p = this.pending.get(r.id);
      if (p) { clearTimeout(p.timer); this.pending.delete(r.id); p.resolve(r); }
    }));
    sock.on("close", () => this.failAll(new DisconnectedError(adminMsg(this.lang(), "disconnected"))));
    sock.on("error", () => { /* close가 뒤따른다 */ });
  }

  request(op: string, params: object, timeoutMs = this.timeoutMs): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.sock.destroyed) { reject(new DisconnectedError(adminMsg(this.lang(), "disconnected"))); return; }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeoutError(adminMsg(this.lang(), "no_answer", { op, ms: timeoutMs })));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sock.write(encodeFrame({ op, id, ...params }));
    });
  }

  close(): void { this.sock.destroy(); }

  private failAll(e: Error): void {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(e); }
    this.pending.clear();
  }
}
